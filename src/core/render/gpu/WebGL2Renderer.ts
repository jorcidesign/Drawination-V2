// src/core/render/gpu/WebGL2Renderer.ts
//
// Backend de rasterización WebGL2. Sin estado de escena: recibe ítems, geometría
// y una cámara (matriz mundo → píxeles de dispositivo) y dibuja sobre Surfaces.
//
//   Surface = conjunto de FBOs de un tamaño dado (capas, scratch, MSAA, flotante).
//   Existe una Surface de pantalla y se crean Surfaces efímeras para exportar.
//
// Patrones tomados de TopHatch.Concepts.Core (símbolos de TopHatch_Concepts_Core):
//   • CommonStampStroke / CustomStampStrokeGrain  → modos ELLIPSE / TIP del shader de stamp
//   • ClearPixelShader + BlitImagePixelShader     → composición de capas
//   • FillStrokePixelShader                       → relleno nonzero por stencil
//   • TileAtlas / AsyncTiledItemRenderer          → exportación por tiles (ver renderRegionToPixels)

import type { BoundingBox } from '../../math/BoundingBox';
import type { Mat2D } from '../../math/Mat2D';
import { Mat2DUtils } from '../../math/Mat2D';
import {
    ShaderProgram, RenderTexture, MultisampleTarget,
    createTextureFromSource, parseHexColor,
} from '../../gl/GLUtils';
import {
    STAMP_VS, STAMP_FS, SHAPE_VS, SHAPE_FS, COMPOSITE_VS, COMPOSITE_FS,
    STAMP_MODE, MAX_INK_FIBERS,
} from './shaders';
import type { StrokeBlend, StrokeGeometry, TipRegistry, FloatList } from './StrokeGeometry';
import { FLOATS_PER_INSTANCE } from './StrokeGeometry';
import type { TipSource } from './StampSink';
import type { GeometryCache, GeometryDisposer } from './GeometryCache';
import type { SceneItem } from './Scene';

type BlendMode = 'over' | 'erase' | 'max' | 'none';

interface GpuBatch {
    mode: number;
    vao: WebGLVertexArrayObject;
    buffer: WebGLBuffer;
    count: number;
    tipKey?: string;
    fibers?: Float32Array;
    fiberCount?: number;
}

interface GpuShape {
    kind: 'polygon' | 'circles';
    vao: WebGLVertexArrayObject;
    buffer: WebGLBuffer;
    count: number;
    bbox: BoundingBox;
    opacity: number;
}

interface GpuGeometry {
    version: number;
    batches: GpuBatch[];
    shapes: GpuShape[];
    tipKeys: string[];
}

interface TipEntry { tex: WebGLTexture; refs: number; lastUsed: number }

/** Texturas de punta sin referencias que se conservan (LRU) para reutilizarlas. */
const MAX_IDLE_TIPS = 64;
interface ImageEntry { tex: WebGLTexture | null; loading: boolean; failed: boolean }

export class Surface {
    public width: number;
    public height: number;
    public readonly layers = new Map<number, RenderTexture>();
    public readonly liveBases = new Map<number, RenderTexture>();
    public scratch: RenderTexture;
    public msaa: MultisampleTarget;
    public floating: RenderTexture | null = null;
    private gl: WebGL2RenderingContext;

    constructor(gl: WebGL2RenderingContext, width: number, height: number) {
        this.gl = gl;
        this.width = Math.max(1, Math.floor(width));
        this.height = Math.max(1, Math.floor(height));
        this.scratch = new RenderTexture(gl, this.width, this.height);
        this.msaa = new MultisampleTarget(gl, this.width, this.height);
    }

    public layer(index: number): RenderTexture {
        let t = this.layers.get(index);
        if (!t) {
            t = new RenderTexture(this.gl, this.width, this.height);
            t.clear();
            this.layers.set(index, t);
        }
        return t;
    }

    public liveBase(index: number): RenderTexture {
        let t = this.liveBases.get(index);
        if (!t) {
            t = new RenderTexture(this.gl, this.width, this.height);
            t.clear();
            this.liveBases.set(index, t);
        }
        return t;
    }

    public floatingTarget(): RenderTexture {
        if (!this.floating) this.floating = new RenderTexture(this.gl, this.width, this.height);
        return this.floating;
    }

    public resize(width: number, height: number): void {
        this.width = Math.max(1, Math.floor(width));
        this.height = Math.max(1, Math.floor(height));
        for (const t of this.layers.values()) t.resize(this.width, this.height);
        for (const t of this.liveBases.values()) t.resize(this.width, this.height);
        this.scratch.resize(this.width, this.height);
        this.msaa.resize(this.width, this.height);
        this.floating?.resize(this.width, this.height);
    }

    /** Libera FBOs de capas que ya no existen. */
    public pruneLayers(keep: Set<number>): void {
        for (const [idx, t] of this.layers) {
            if (!keep.has(idx)) { t.dispose(); this.layers.delete(idx); }
        }
    }

    public dispose(): void {
        for (const t of this.layers.values()) t.dispose();
        for (const t of this.liveBases.values()) t.dispose();
        this.layers.clear();
        this.liveBases.clear();
        this.scratch.dispose();
        this.msaa.dispose();
        this.floating?.dispose();
    }
}

export interface LayerRenderOptions {
    cache: GeometryCache;
    /** Ítems a omitir (selección flotante del TransformHandle). */
    exclude?: Set<string> | null;
    /** Región visible en mundo para culling (null = sin culling). */
    region?: BoundingBox | null;
}

export class WebGL2Renderer implements TipRegistry, GeometryDisposer {
    public readonly gl: WebGL2RenderingContext;
    public readonly canvas: HTMLCanvasElement;
    public readonly maxTextureSize: number;

    private stampProg: ShaderProgram;
    private shapeProg: ShaderProgram;
    private compProg: ShaderProgram;

    private cornerBuffer: WebGLBuffer;     // quad -1..1 (stamps)
    private unitQuadBuffer: WebGLBuffer;   // quad 0..1 (composición)
    private compVao: WebGLVertexArrayObject;
    private singleVao: WebGLVertexArrayObject;
    private singleBuffer: WebGLBuffer;

    private tips = new Map<string, TipEntry>();
    private tipClock = 0;
    private images = new Map<string, ImageEntry>();
    private mat3 = new Float32Array(9);
    private fiberScratch = new Float32Array(MAX_INK_FIBERS * 4);

    /** Se invoca cuando un recurso asíncrono (imagen) termina de cargar. */
    public onAsyncResourceReady: (() => void) | null = null;

    constructor(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        const gl = canvas.getContext('webgl2', {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            desynchronized: true,
            powerPreference: 'high-performance',
        });
        if (!gl) throw new Error('WebGL2 no está disponible en este navegador.');
        this.gl = gl;
        this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;

        this.stampProg = new ShaderProgram(gl, STAMP_VS, STAMP_FS, 'stamp');
        this.shapeProg = new ShaderProgram(gl, SHAPE_VS, SHAPE_FS, 'shape');
        this.compProg = new ShaderProgram(gl, COMPOSITE_VS, COMPOSITE_FS, 'composite');

        this.cornerBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        this.unitQuadBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

        this.compVao = gl.createVertexArray()!;
        gl.bindVertexArray(this.compVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);

        this.singleBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.singleBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, FLOATS_PER_INSTANCE * 4, gl.DYNAMIC_DRAW);
        this.singleVao = this.createInstanceVao(this.singleBuffer);

        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
    }

    // ── Recursos ─────────────────────────────────────────────────────────

    private createInstanceVao(buffer: WebGLBuffer): WebGLVertexArrayObject {
        const gl = this.gl;
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, FLOATS_PER_INSTANCE * 4, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, FLOATS_PER_INSTANCE * 4, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.bindVertexArray(null);
        return vao;
    }

    public createSurface(width: number, height: number): Surface {
        return new Surface(this.gl, width, height);
    }

    /** TipRegistry: captura el contenido actual del canvas de la punta. */
    public ensureTip(tip: TipSource): void {
        const e = this.tips.get(tip.key);
        if (e) { e.lastUsed = ++this.tipClock; return; }
        const tex = createTextureFromSource(this.gl, tip.canvas, true);
        this.tips.set(tip.key, { tex, refs: 0, lastUsed: ++this.tipClock });
    }

    /**
     * Libera texturas de punta sin referencias más allá del cupo LRU.
     * No se borran al llegar a 0 refs: la geometría en vivo se re-sube en cada
     * pointermove y el canvas de la punta del renderer ya puede tener otro color.
     */
    private trimIdleTips(): void {
        const idle = [...this.tips.entries()].filter(([, t]) => t.refs <= 0);
        if (idle.length <= MAX_IDLE_TIPS) return;
        idle.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
        for (let i = 0; i < idle.length - MAX_IDLE_TIPS; i++) {
            const [key, t] = idle[i];
            this.gl.deleteTexture(t.tex);
            this.tips.delete(key);
        }
    }

    public disposeGeometry(geom: StrokeGeometry): void {
        const gpu = geom.gpu as GpuGeometry | null;
        if (!gpu) return;
        this.releaseGpu(gpu);
        geom.gpu = null;
    }

    private releaseGpu(gpu: GpuGeometry): void {
        const gl = this.gl;
        for (const b of gpu.batches) { gl.deleteVertexArray(b.vao); gl.deleteBuffer(b.buffer); }
        for (const s of gpu.shapes) { gl.deleteVertexArray(s.vao); gl.deleteBuffer(s.buffer); }
        for (const key of gpu.tipKeys) {
            const t = this.tips.get(key);
            if (t) t.refs = Math.max(0, t.refs - 1);
        }
        this.trimIdleTips();
    }

    private upload(geom: StrokeGeometry): GpuGeometry {
        const existing = geom.gpu as GpuGeometry | null;
        if (existing && existing.version === geom.version) return existing;

        const gl = this.gl;
        const gpu: GpuGeometry = { version: geom.version, batches: [], shapes: [], tipKeys: [] };

        const addBatch = (mode: number, list: FloatList, extra?: Partial<GpuBatch>) => {
            if (list.length === 0) return;
            const buffer = gl.createBuffer()!;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, list.view(), gl.STATIC_DRAW);
            const vao = this.createInstanceVao(buffer);
            gpu.batches.push({ mode, vao, buffer, count: list.instanceCount, ...extra });
        };

        addBatch(STAMP_MODE.ELLIPSE, geom.ellipses);
        for (const ink of geom.inks.values()) {
            const n = Math.min(MAX_INK_FIBERS, ink.fibers.length);
            const fibers = new Float32Array(MAX_INK_FIBERS * 4);
            for (let i = 0; i < n; i++) {
                const f = ink.fibers[i];
                fibers.set([f.nx, f.fiberWidth, f.lengthRatio, f.offsetY], i * 4);
            }
            addBatch(STAMP_MODE.INK, ink.instances, { fibers, fiberCount: n });
        }
        for (const tip of geom.tips.values()) {
            let entry = this.tips.get(tip.key);
            if (!entry) {
                // Descartada por el LRU: re-registrar desde la fuente del lote
                this.ensureTip(tip.source);
                entry = this.tips.get(tip.key)!;
            }
            entry.refs++;
            entry.lastUsed = ++this.tipClock;
            gpu.tipKeys.push(tip.key);
            addBatch(STAMP_MODE.TIP, tip.instances, { tipKey: tip.key });
        }
        addBatch(STAMP_MODE.CAPSULE, geom.capsules);

        for (const shape of geom.shapes) {
            const buffer = gl.createBuffer()!;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, shape.data, gl.STATIC_DRAW);
            let vao: WebGLVertexArrayObject;
            let count: number;
            if (shape.kind === 'polygon') {
                vao = gl.createVertexArray()!;
                gl.bindVertexArray(vao);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
                gl.bindVertexArray(null);
                count = shape.data.length / 2;
            } else {
                vao = this.createInstanceVao(buffer);
                count = shape.data.length / FLOATS_PER_INSTANCE;
            }
            gpu.shapes.push({ kind: shape.kind, vao, buffer, count, bbox: shape.bbox, opacity: shape.opacity });
        }

        // Liberar la versión anterior DESPUÉS de tomar las referencias nuevas:
        // si no, la punta compartida llega a 0 refs y se pierde entre medias.
        if (existing) this.releaseGpu(existing);
        geom.gpu = gpu;
        return gpu;
    }

    // ── Imágenes (moodboard) ─────────────────────────────────────────────

    private imageTexture(item: SceneItem): WebGLTexture | null {
        const key = item.id;
        let entry = this.images.get(key);
        if (entry) return entry.tex;
        entry = { tex: null, loading: true, failed: false };
        this.images.set(key, entry);

        const blob = item.event.imageBlob;
        if (!blob) { entry.loading = false; entry.failed = true; return null; }

        const max = Math.min(this.maxTextureSize, 8192);
        const w = item.event.imageWidth ?? 0;
        const h = item.event.imageHeight ?? 0;
        const scale = Math.min(1, max / Math.max(w || 1, h || 1));
        const opts: ImageBitmapOptions = scale < 1
            ? { resizeWidth: Math.max(1, Math.round(w * scale)), resizeHeight: Math.max(1, Math.round(h * scale)), resizeQuality: 'high' }
            : {};

        createImageBitmap(blob, opts).then(bmp => {
            entry!.tex = createTextureFromSource(this.gl, bmp, true);
            entry!.loading = false;
            bmp.close();
            this.onAsyncResourceReady?.();
        }).catch(err => {
            console.error('[WebGL2Renderer] Error decodificando imagen', err);
            entry!.loading = false;
            entry!.failed = true;
        });
        return null;
    }

    public releaseImage(id: string): void {
        const e = this.images.get(id);
        if (e?.tex) this.gl.deleteTexture(e.tex);
        this.images.delete(id);
    }

    // ── Estado GL ────────────────────────────────────────────────────────

    /** Textura 1×1 transparente para la unidad 0 cuando el modo no muestrea. */
    private placeholderTex: WebGLTexture | null = null;

    private unbindSampler(): void {
        const gl = this.gl;
        if (!this.placeholderTex) {
            this.placeholderTex = gl.createTexture()!;
            gl.bindTexture(gl.TEXTURE_2D, this.placeholderTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.placeholderTex);
    }

    private setBlend(mode: BlendMode): void {
        const gl = this.gl;
        if (mode === 'none') { gl.disable(gl.BLEND); return; }
        gl.enable(gl.BLEND);
        if (mode === 'max') {
            gl.blendEquation(gl.MAX);
            gl.blendFunc(gl.ONE, gl.ONE);
            return;
        }
        gl.blendEquation(gl.FUNC_ADD);
        if (mode === 'over') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        else gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    }

    private setScissorFromBox(targetW: number, targetH: number, box: BoundingBox): boolean {
        const gl = this.gl;
        const x0 = Math.max(0, Math.floor(box.minX) - 2);
        const y0 = Math.max(0, Math.floor(box.minY) - 2);
        const x1 = Math.min(targetW, Math.ceil(box.maxX) + 2);
        const y1 = Math.min(targetH, Math.ceil(box.maxY) + 2);
        if (x1 <= x0 || y1 <= y0) return false;
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x0, targetH - y1, x1 - x0, y1 - y0);
        this._scissor = [x0, targetH - y1, x1, targetH - y0];
        return true;
    }
    private _scissor: [number, number, number, number] = [0, 0, 0, 0];

    // ── Dibujo de geometría ──────────────────────────────────────────────

    /**
     * Dibuja un trazo sobre `target`. `M` = local → píxeles del target.
     * `blendOverride` permite forzar 'over' (p.ej. selección flotante de un borrado).
     */
    public drawGeometry(
        surface: Surface,
        target: RenderTexture,
        geom: StrokeGeometry,
        M: ArrayLike<number>,
        blendOverride?: StrokeBlend,
    ): void {
        if (geom.isEmpty()) return;
        const gl = this.gl;
        const gpu = this.upload(geom);
        const blend: BlendMode = blendOverride ?? geom.blend;
        const pxLocal = 1 / Mat2DUtils.scaleOf(M);

        target.bind();
        if (gpu.batches.length > 0) {
            this.setBlend(blend);
            const p = this.stampProg;
            p.use();
            gl.uniformMatrix3fv(p.loc('u_matrix'), false, Mat2DUtils.toMat3(M, this.mat3));
            gl.uniform2f(p.loc('u_resolution'), target.width, target.height);
            gl.uniform1f(p.loc('u_pxLocal'), pxLocal);
            gl.uniform1f(p.loc('u_opacity'), 1);
            gl.uniform3f(p.loc('u_color'), geom.color[0], geom.color[1], geom.color[2]);
            gl.uniform1i(p.loc('u_tip'), 0);
            gl.uniform1f(p.loc('u_grain'), geom.grain);
            gl.uniform1f(p.loc('u_grainScale'), geom.grainScale);

            for (const b of gpu.batches) {
                gl.uniform1i(p.loc('u_mode'), b.mode);
                if (b.mode === STAMP_MODE.TIP) {
                    const t = b.tipKey ? this.tips.get(b.tipKey) : null;
                    if (!t) continue;
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindTexture(gl.TEXTURE_2D, t.tex);
                } else {
                    // u_tip existe en el programa aunque el modo no lo muestree: si la
                    // unidad 0 conserva la textura del target (p.ej. la capa compuesta en
                    // el frame anterior) WebGL detecta un feedback loop y DESCARTA el draw.
                    this.unbindSampler();
                }
                if (b.mode === STAMP_MODE.INK) {
                    gl.uniform4fv(p.loc('u_fibers'), b.fibers ?? this.fiberScratch);
                    gl.uniform1i(p.loc('u_fiberCount'), b.fiberCount ?? 0);
                }
                gl.bindVertexArray(b.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.count);
            }
            gl.bindVertexArray(null);
        }

        for (const shape of gpu.shapes) {
            this.drawShape(surface, target, shape, M, geom.color, blend, pxLocal);
        }
    }

    private drawShape(
        surface: Surface,
        target: RenderTexture,
        shape: GpuShape,
        M: ArrayLike<number>,
        color: [number, number, number],
        blend: BlendMode,
        pxLocal: number,
    ): void {
        const gl = this.gl;
        const screenBox = Mat2DUtils.transformBBox(shape.bbox, M);
        if (!this.setScissorFromBox(target.width, target.height, screenBox)) return;

        if (shape.kind === 'polygon') {
            // 1) Stencil nonzero en el buffer MSAA (bordes con antialiasing por muestra)
            surface.msaa.bind();
            gl.clearColor(0, 0, 0, 0);
            gl.clearStencil(0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

            const p = this.shapeProg;
            p.use();
            gl.uniformMatrix3fv(p.loc('u_matrix'), false, Mat2DUtils.toMat3(M, this.mat3));
            gl.uniform2f(p.loc('u_resolution'), surface.msaa.width, surface.msaa.height);
            gl.bindVertexArray(shape.vao);

            this.setBlend('none');
            gl.enable(gl.STENCIL_TEST);
            gl.colorMask(false, false, false, false);
            gl.stencilFunc(gl.ALWAYS, 0, 0xff);
            gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
            gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
            gl.drawArrays(gl.TRIANGLE_FAN, 0, shape.count);

            // 2) Cobertura donde winding ≠ 0
            gl.colorMask(true, true, true, true);
            gl.stencilFunc(gl.NOTEQUAL, 0, 0xff);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
            gl.drawArrays(gl.TRIANGLE_FAN, 0, shape.count);
            gl.disable(gl.STENCIL_TEST);
            gl.bindVertexArray(null);

            // 3) Resolver MSAA → scratch
            const [sx0, sy0, sx1, sy1] = this._scissor;
            gl.disable(gl.SCISSOR_TEST);
            surface.msaa.resolveTo(surface.scratch, sx0, sy0, sx1, sy1);
            gl.enable(gl.SCISSOR_TEST);
        } else {
            // Unión de círculos: cobertura máxima (sin acumulación) en scratch
            surface.scratch.bind();
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            this.setBlend('max');
            const p = this.stampProg;
            p.use();
            gl.uniformMatrix3fv(p.loc('u_matrix'), false, Mat2DUtils.toMat3(M, this.mat3));
            gl.uniform2f(p.loc('u_resolution'), surface.scratch.width, surface.scratch.height);
            gl.uniform1f(p.loc('u_pxLocal'), pxLocal);
            gl.uniform1f(p.loc('u_opacity'), 1);
            gl.uniform3f(p.loc('u_color'), 1, 1, 1);
            gl.uniform1f(p.loc('u_grain'), 0);
            gl.uniform1i(p.loc('u_mode'), STAMP_MODE.ELLIPSE);
            this.unbindSampler();
            gl.bindVertexArray(shape.vao);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, shape.count);
            gl.bindVertexArray(null);
        }

        // 4) Componer la máscara con color × opacidad uniforme sobre el target
        target.bind();
        this.setBlend(blend);
        this.drawTexture(surface.scratch.texture, target.width, target.height,
            [0, 0, target.width, target.height], [0, 1, 1, 0], shape.opacity, color);
        gl.disable(gl.SCISSOR_TEST);
    }

    /** Dibuja una imagen del moodboard (quad texturizado con su matriz). */
    public drawImageItem(target: RenderTexture, item: SceneItem, M: ArrayLike<number>, opacity = 1, blend: StrokeBlend = 'over'): boolean {
        const tex = this.imageTexture(item);
        if (!tex) return false;
        const gl = this.gl;
        const b = item.localBBox;
        const inst = new Float32Array([
            (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2,
            (b.maxX - b.minX) / 2, (b.maxY - b.minY) / 2,
            0, opacity, 0, 0,
        ]);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.singleBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst);

        target.bind();
        this.setBlend(blend);
        const p = this.stampProg;
        p.use();
        gl.uniformMatrix3fv(p.loc('u_matrix'), false, Mat2DUtils.toMat3(M, this.mat3));
        gl.uniform2f(p.loc('u_resolution'), target.width, target.height);
        gl.uniform1f(p.loc('u_pxLocal'), 1e-4); // sin margen AA: bordes nítidos
        gl.uniform1f(p.loc('u_opacity'), 1);
        gl.uniform1f(p.loc('u_grain'), 0);
        gl.uniform1i(p.loc('u_mode'), STAMP_MODE.TIP);
        gl.uniform1i(p.loc('u_tip'), 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindVertexArray(this.singleVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
        gl.bindVertexArray(null);
        return true;
    }

    /**
     * Renderiza el contenido confirmado de una capa en `target` (limpia antes).
     * Devuelve cuántos ítems no pudieron dibujarse por falta de datos/recursos.
     */
    public renderLayerItems(
        surface: Surface,
        target: RenderTexture,
        items: SceneItem[],
        camera: ArrayLike<number>,
        opts: LayerRenderOptions,
    ): number {
        target.clear();
        let missing = 0;
        for (const item of items) {
            if (opts.exclude?.has(item.id)) continue;
            const M = item.matrix ? Mat2DUtils.multiply(camera, item.matrix) : camera;
            if (item.kind === 'image') {
                if (!this.drawImageItem(target, item, M)) missing++;
                continue;
            }
            const geom = opts.cache.get(item);
            if (!geom) { missing++; continue; }
            this.drawGeometry(surface, target, geom, M);
        }
        return missing;
    }

    // ── Composición ──────────────────────────────────────────────────────

    /**
     * Dibuja una textura sobre el framebuffer ligado. rect en píxeles (origen arriba-izq.),
     * uv = [u0, v0, u1, v1] correspondientes a las esquinas superior-izq. e inferior-der.
     */
    public drawTexture(
        tex: WebGLTexture,
        targetW: number,
        targetH: number,
        rect: [number, number, number, number],
        uv: [number, number, number, number],
        opacity: number,
        tint: [number, number, number] | null = null,
    ): void {
        const gl = this.gl;
        const p = this.compProg;
        p.use();
        gl.uniform4f(p.loc('u_rect'), rect[0], rect[1], rect[2], rect[3]);
        gl.uniform4f(p.loc('u_uvRect'), uv[0], uv[1], uv[2], uv[3]);
        gl.uniform2f(p.loc('u_resolution'), targetW, targetH);
        gl.uniform1f(p.loc('u_opacity'), opacity);
        gl.uniform1i(p.loc('u_tint'), tint ? 1 : 0);
        if (tint) gl.uniform3f(p.loc('u_color'), tint[0], tint[1], tint[2]);
        gl.uniform1i(p.loc('u_tex'), 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindVertexArray(this.compVao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindVertexArray(null);
    }

    /** Copia exacta (mismo tamaño) entre dos RenderTextures. */
    public copy(src: RenderTexture, dst: RenderTexture): void {
        const gl = this.gl;
        gl.disable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fbo);
        gl.blitFramebuffer(0, 0, src.width, src.height, 0, 0, dst.width, dst.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }

    /**
     * Compone capas sobre el framebuffer `fbo` (null = pantalla) con fondo opaco.
     */
    public compose(
        fbo: WebGLFramebuffer | null,
        width: number,
        height: number,
        background: string | null,
        layers: Array<{ tex: WebGLTexture; opacity: number }>,
    ): void {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, width, height);
        gl.disable(gl.SCISSOR_TEST);
        if (background) {
            const [r, g, b] = parseHexColor(background);
            gl.clearColor(r, g, b, 1);
        } else {
            gl.clearColor(0, 0, 0, 0);
        }
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.setBlend('over');
        for (const l of layers) {
            if (l.opacity <= 0) continue;
            this.drawTexture(l.tex, width, height, [0, 0, width, height], [0, 1, 1, 0], l.opacity);
        }
    }

    /** Lee píxeles RGBA del framebuffer ligado (origen GL abajo-izq.). */
    public readPixels(fbo: WebGLFramebuffer | null, x: number, y: number, w: number, h: number): Uint8Array {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        const out = new Uint8Array(w * h * 4);
        gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return out;
    }

    public resizeCanvas(cssW: number, cssH: number, dpr: number): void {
        const w = Math.max(1, Math.round(cssW * dpr));
        const h = Math.max(1, Math.round(cssH * dpr));
        if (this.canvas.width !== w) this.canvas.width = w;
        if (this.canvas.height !== h) this.canvas.height = h;
        this.canvas.style.width = `${cssW}px`;
        this.canvas.style.height = `${cssH}px`;
    }

    public isContextLost(): boolean {
        return this.gl.isContextLost();
    }

    /** Matriz cámara para renderizar un rectángulo del mundo a WxH píxeles. */
    public static regionCamera(region: { x: number; y: number; width: number; height: number }, W: number, H: number): Mat2D {
        const sx = W / region.width;
        const sy = H / region.height;
        return [sx, 0, 0, sy, -region.x * sx, -region.y * sy];
    }
}
