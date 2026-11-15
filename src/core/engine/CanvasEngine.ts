// src/core/engine/CanvasEngine.ts
//
// V1 — Motor de lienzo infinito sobre WebGL2.
//
// Antes: 10 <canvas> 2D fijos de 1180×1180 + paintingCanvas, movidos con CSS transform.
// Ahora: UN <canvas> WebGL2 a pantalla completa (× devicePixelRatio) + un overlay 2D
// para UI en espacio de pantalla (lazo, handles, artboard, cursor de Empuje).
//
// Cada capa lógica vive como FBO (textura RGBA8 premultiplicada) del tamaño del
// viewport; su contenido se re-rasteriza desde la geometría vectorial cacheada
// cuando cambian la cámara o los ítems de esa capa (no hay pixelación al hacer zoom).

import { WebGL2Renderer, type Surface } from '../render/gpu/WebGL2Renderer';
import { GeometryCache } from '../render/gpu/GeometryCache';
import { Scene, type SceneItem } from '../render/gpu/Scene';
import { StrokeGeometry, type StrokeBlend } from '../render/gpu/StrokeGeometry';
import type { Mat2D } from '../math/Mat2D';
import { Mat2DUtils } from '../math/Mat2D';
import type { BoundingBox } from '../math/BoundingBox';
import type { ViewportManager } from '../camera/ViewportManager';
import { Artboard, type ArtboardRect } from './Artboard';
import { parseHexColor, RenderTexture } from '../gl/GLUtils';

export const DEFAULT_BACKGROUND_COLOR = '#ffffff';

export type OverlayPainter = (ctx: CanvasRenderingContext2D, engine: CanvasEngine) => void;

interface LiveStroke {
    geom: StrokeGeometry;
    layer: number;
    /** Id del evento confirmado — se dibuja en vivo hasta que la escena lo incluya. */
    eventId: string | null;
}

export interface RegionRenderOptions {
    scene?: Scene;
    background?: string | null;
    /** Lado máximo de tile (exportación por tiles). */
    tileSize?: number;
}

export class CanvasEngine {
    public readonly container: HTMLDivElement;
    public readonly glCanvas: HTMLCanvasElement;
    public readonly overlayCanvas: HTMLCanvasElement;
    public readonly overlayCtx: CanvasRenderingContext2D;
    public readonly renderer: WebGL2Renderer;
    public readonly geometry: GeometryCache;
    public readonly artboard: Artboard;

    public activeLayerIndex = 0;
    /** Bloquea la entrada de dibujo (timelapse en vivo). */
    public inputLocked = false;
    /** Muestra el marco del artboard en el overlay. */
    public showArtboard = true;

    /** Callback: ids cuyos datos binarios no están en RAM (los carga el CanvasRebuilder). */
    public onMissingData: ((ids: string[]) => void) | null = null;

    private viewport: ViewportManager | null = null;
    private surface: Surface;
    private composeTarget: RenderTexture | null = null;
    private scene: Scene = Scene.empty();
    private layerSignatures = new Map<number, string>();
    private dirtyLayers = new Set<number>();
    private allDirty = true;
    private lastCameraKey = '';

    private lives: LiveStroke[] = [];

    private floatingIds: Set<string> | null = null;
    private floatingMatrix: Mat2D = [1, 0, 0, 1, 0, 0];
    private floatingDirty = false;
    private dimLayer: number | null = null;
    /**
     * Snapshot CPU del framebuffer compuesto para el cuentagotas: una sola lectura
     * gl.readPixels (síncrona) por cambio de contenido, en lugar de una por pointermove.
     */
    private colorSnapshot: { w: number; h: number; px: Uint8Array } | null = null;

    private overlays = new Map<string, OverlayPainter>();
    private backgroundPreview: string | null = null;
    private frameRequested = false;
    private lastMissingKey = '';

    constructor(width: number = 1180, height: number = 1180) {
        this.artboard = new Artboard(width, height);

        this.container = document.createElement('div');
        this.container.id = 'drawination-engine';
        this.container.style.touchAction = 'none';
        this.container.style.userSelect = 'none';

        this.glCanvas = document.createElement('canvas');
        this.glCanvas.className = 'drawination-gl';
        this.glCanvas.style.position = 'absolute';
        this.glCanvas.style.inset = '0';
        this.container.appendChild(this.glCanvas);

        this.overlayCanvas = document.createElement('canvas');
        this.overlayCanvas.className = 'drawination-overlay';
        this.overlayCanvas.style.position = 'absolute';
        this.overlayCanvas.style.inset = '0';
        this.overlayCanvas.style.pointerEvents = 'none';
        this.container.appendChild(this.overlayCanvas);
        this.overlayCtx = this.overlayCanvas.getContext('2d')!;

        this.renderer = new WebGL2Renderer(this.glCanvas);
        this.renderer.onAsyncResourceReady = () => this.invalidateAll();
        this.geometry = new GeometryCache(this.renderer, this.renderer);
        this.surface = this.renderer.createSurface(1, 1);

        this.glCanvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            console.error('[CanvasEngine] Contexto WebGL2 perdido.');
        });

        this.artboard.onChange(() => this.requestRender());
        window.addEventListener('resize', () => this.invalidateAll());
    }

    // ── Compatibilidad (tamaño "del lienzo" = artboard) ───────────────────

    public get width(): number { return this.artboard.width; }
    public get height(): number { return this.artboard.height; }

    /** NEW_PROJECT: redimensiona el artboard (el lienzo es infinito). */
    public resize(newWidth: number, newHeight: number): void {
        this.artboard.set({ x: 0, y: 0, width: newWidth, height: newHeight });
    }

    public attachViewport(viewport: ViewportManager): void {
        this.viewport = viewport;
        viewport.onChange(() => { this.colorSnapshot = null; this.requestRender(); });
        this.requestRender();
    }

    public getViewport(): ViewportManager | null {
        return this.viewport;
    }

    // ── Escena ───────────────────────────────────────────────────────────

    public getScene(): Scene {
        return this.scene;
    }

    public setScene(scene: Scene): void {
        const prev = this.scene;
        this.scene = scene;

        // Diff por capa: sólo se re-rasterizan las capas cuyo contenido cambió
        const nextSigs = new Map<number, string>();
        for (const [layer, items] of scene.itemsByLayer) nextSigs.set(layer, layerSignature(items));
        const allLayers = new Set<number>([...nextSigs.keys(), ...this.layerSignatures.keys()]);
        for (const l of allLayers) {
            if (nextSigs.get(l) !== this.layerSignatures.get(l)) this.dirtyLayers.add(l);
        }
        this.layerSignatures = nextSigs;

        // Los trazos en vivo ya confirmados que la escena contiene dejan de ser "live"
        if (this.lives.length > 0) {
            this.lives = this.lives.filter(l => !(l.eventId && scene.itemsById.has(l.eventId)));
        }

        if (this.floatingIds) this.floatingDirty = true;

        // Liberar FBOs de capas eliminadas
        const keep = new Set(scene.layers.map(l => l.index));
        for (const l of this.lives) keep.add(l.layer);
        keep.add(this.activeLayerIndex);
        this.surface.pruneLayers(keep);

        // Presupuesto de geometría
        if (prev !== scene) {
            const liveKeys = new Set(scene.items.map(i => i.geometryKey));
            this.geometry.trim(liveKeys);
        }
        this.requestRender();
    }

    /** Override temporal del color de fondo (preview del selector). */
    public setBackgroundPreview(color: string | null): void {
        this.backgroundPreview = color;
        this.requestRender();
    }

    public getBackgroundColor(): string {
        return this.backgroundPreview ?? this.scene.background;
    }

    public invalidateAll(): void {
        this.allDirty = true;
        this.floatingDirty = true;
        this.requestRender();
    }

    public invalidateLayer(layer: number): void {
        this.dirtyLayers.add(layer);
        this.requestRender();
    }

    // ── Trazo en vivo ────────────────────────────────────────────────────

    public beginLiveStroke(layer: number, color: string, blend: StrokeBlend): StrokeGeometry {
        const geom = new StrokeGeometry(this.renderer);
        geom.color = parseHexColor(color);
        geom.blend = blend;
        this.lives.push({ geom, layer, eventId: null });
        this.dirtyLayers.add(layer);
        this.requestRender();
        return geom;
    }

    /** El trazo se confirmó en el historial: su geometría pasa a la caché. */
    public commitLiveStroke(geom: StrokeGeometry, eventId: string): void {
        const live = this.lives.find(l => l.geom === geom);
        this.geometry.adopt(eventId, geom);
        if (live) live.eventId = eventId;
        if (this.scene.itemsById.has(eventId)) {
            this.lives = this.lives.filter(l => l.geom !== geom);
        }
        this.requestRender();
    }

    public cancelLiveStroke(geom: StrokeGeometry): void {
        const live = this.lives.find(l => l.geom === geom);
        if (!live) return;
        this.lives = this.lives.filter(l => l !== live);
        this.dirtyLayers.add(live.layer);
        this.requestRender();
    }

    // ── Selección flotante (TransformHandle) ─────────────────────────────

    public setFloatingSelection(ids: Set<string> | null, dimLayer: number | null = null): void {
        const prev = this.floatingIds;
        this.floatingIds = ids && ids.size > 0 ? new Set(ids) : null;
        this.floatingMatrix = [1, 0, 0, 1, 0, 0];
        this.dimLayer = this.floatingIds ? dimLayer : null;
        // Las capas que contienen ítems flotantes (antes o ahora) deben re-renderizarse
        const touched = new Set<string>([...(prev ?? []), ...(this.floatingIds ?? [])]);
        for (const id of touched) {
            const it = this.scene.itemsById.get(id);
            if (it) this.dirtyLayers.add(it.layer);
        }
        this.floatingDirty = true;
        this.requestRender();
    }

    public setFloatingMatrix(m: ArrayLike<number>): void {
        this.floatingMatrix = [m[0], m[1], m[2], m[3], m[4], m[5]];
        this.floatingDirty = true;
        this.requestRender();
    }

    public hasFloatingSelection(): boolean {
        return this.floatingIds !== null;
    }

    // ── Overlay ──────────────────────────────────────────────────────────

    public setOverlay(key: string, painter: OverlayPainter | null): void {
        if (painter) this.overlays.set(key, painter);
        else this.overlays.delete(key);
        this.requestRender();
    }

    /** Compat: antes limpiaba el paintingCanvas. Ahora no hay nada que limpiar. */
    public clearPaintingCanvas(): void {
        this.requestRender();
    }

    // ── Bucle de render ──────────────────────────────────────────────────

    public requestRender(): void {
        if (this.frameRequested) return;
        this.frameRequested = true;
        requestAnimationFrame(() => {
            this.frameRequested = false;
            this.renderFrame();
        });
    }

    /** Matriz mundo → píxeles de dispositivo del canvas WebGL. */
    public getDeviceCamera(): Mat2D {
        const dpr = window.devicePixelRatio || 1;
        const view = this.viewport?.getWorldToScreen() ?? [1, 0, 0, 1, 0, 0];
        return Mat2DUtils.multiply([dpr, 0, 0, dpr, 0, 0], view);
    }

    public renderFrame(): void {
        if (this.renderer.isContextLost()) return;
        const cssW = this.container.clientWidth || window.innerWidth;
        const cssH = this.container.clientHeight || window.innerHeight;
        const dpr = window.devicePixelRatio || 1;

        this.renderer.resizeCanvas(cssW, cssH, dpr);
        this.resizeOverlay(cssW, cssH, dpr);
        const W = this.glCanvas.width;
        const H = this.glCanvas.height;
        if (this.surface.width !== W || this.surface.height !== H) {
            this.surface.resize(W, H);
            this.allDirty = true;
        }

        const camera = this.getDeviceCamera();
        const camKey = `${camera.join(',')}|${W}x${H}`;
        if (camKey !== this.lastCameraKey) {
            this.lastCameraKey = camKey;
            this.allDirty = true;
        }

        this.geometry.beginFrame();
        const inv = Mat2DUtils.invert(camera);
        const region = boundsOfScreen(inv, W, H);
        const liveLayers = new Set(this.lives.map(l => l.layer));

        const layersToRender = this.allDirty
            ? new Set<number>([...this.scene.layers.map(l => l.index), ...liveLayers, ...this.dirtyLayers])
            : new Set<number>(this.dirtyLayers);
        this.allDirty = false;
        this.dirtyLayers.clear();
        // Cualquier cambio de píxeles invalida el snapshot del cuentagotas
        if (layersToRender.size > 0 || liveLayers.size > 0 || (this.floatingIds && this.floatingDirty)) {
            this.colorSnapshot = null;
        }

        let missingIds: string[] = [];
        for (const layer of layersToRender) {
            const items = this.scene.queryLayer(layer, region);
            const target = liveLayers.has(layer) ? this.surface.liveBase(layer) : this.surface.layer(layer);
            const missing = this.renderer.renderLayerItems(this.surface, target, items, camera, {
                cache: this.geometry,
                exclude: this.floatingIds,
                region,
            });
            if (missing > 0) missingIds = missingIds.concat(this.geometry.missing(items));
        }

        // Trazos en vivo sobre la base confirmada de su capa
        for (const layer of liveLayers) {
            const base = this.surface.liveBase(layer);
            const dst = this.surface.layer(layer);
            this.renderer.copy(base, dst);
            for (const live of this.lives) {
                if (live.layer !== layer) continue;
                this.renderer.drawGeometry(this.surface, dst, live.geom, camera);
            }
        }

        // Selección flotante
        if (this.floatingIds && this.floatingDirty) {
            const floatTarget = this.surface.floatingTarget();
            floatTarget.clear();
            const fcam = Mat2DUtils.multiply(camera, this.floatingMatrix);
            const floatLayers = new Set<number>();
            for (const item of this.scene.items) {
                if (this.floatingIds.has(item.id)) {
                    floatLayers.add(item.layer);
                    const M = item.matrix ? Mat2DUtils.multiply(fcam, item.matrix) : fcam;
                    if (item.kind === 'image') { this.renderer.drawImageItem(floatTarget, item, M); continue; }
                    const geom = this.geometry.get(item);
                    if (!geom) { missingIds.push(item.id); continue; }
                    this.renderer.drawGeometry(this.surface, floatTarget, geom, M);
                } else if (floatLayers.has(item.layer) && item.event.type !== 'ERASE' &&
                    item.worldBBox.maxX >= region.minX && item.worldBBox.minX <= region.maxX &&
                    item.worldBBox.maxY >= region.minY && item.worldBBox.minY <= region.maxY) {
                    // Oclusión por orden Z: lo que está por ENCIMA de la selección
                    // en su capa (en su sitio, sin la matriz flotante) recorta la
                    // selección levantada → Organizar se ve sin salir del handle.
                    const M = item.matrix ? Mat2DUtils.multiply(camera, item.matrix) : camera;
                    if (item.kind === 'image') { this.renderer.drawImageItem(floatTarget, item, M, 1, 'erase'); continue; }
                    const geom = this.geometry.get(item);
                    if (geom) this.renderer.drawGeometry(this.surface, floatTarget, geom, M, 'erase');
                }
            }
        }
        this.floatingDirty = false;

        this.renderer.compose(null, W, H, this.getBackgroundColor(), this.collectComposeLayers(liveLayers));

        this.paintOverlay(cssW, cssH, dpr);

        if (missingIds.length > 0) {
            const key = missingIds.slice(0, 32).join(',');
            if (key !== this.lastMissingKey) {
                this.lastMissingKey = key;
                this.onMissingData?.(Array.from(new Set(missingIds)));
            }
        } else {
            this.lastMissingKey = '';
        }
    }

    private collectComposeLayers(liveLayers: Set<number>): Array<{ tex: WebGLTexture; opacity: number }> {
        const out: Array<{ tex: WebGLTexture; opacity: number }> = [];
        const seen = new Set<number>();
        for (const l of this.scene.layers) {
            seen.add(l.index);
            if (!l.visible) continue;
            const t = this.surface.layers.get(l.index);
            if (!t) continue;
            const dim = this.dimLayer === l.index ? 0.3 : 1;
            out.push({ tex: t.texture, opacity: l.opacity * dim });
        }
        // Capa con trazo en vivo aún no registrada en la escena (p.ej. recién creada)
        for (const l of liveLayers) {
            if (seen.has(l)) continue;
            const t = this.surface.layers.get(l);
            if (t) out.push({ tex: t.texture, opacity: 1 });
        }
        if (this.floatingIds && this.surface.floating) {
            out.push({ tex: this.surface.floating.texture, opacity: 1 });
        }
        return out;
    }

    private resizeOverlay(cssW: number, cssH: number, dpr: number): void {
        const w = Math.round(cssW * dpr);
        const h = Math.round(cssH * dpr);
        if (this.overlayCanvas.width !== w) this.overlayCanvas.width = w;
        if (this.overlayCanvas.height !== h) this.overlayCanvas.height = h;
        this.overlayCanvas.style.width = `${cssW}px`;
        this.overlayCanvas.style.height = `${cssH}px`;
    }

    private paintOverlay(cssW: number, cssH: number, dpr: number): void {
        const ctx = this.overlayCtx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        if (this.showArtboard) this.paintArtboard(ctx, cssW, cssH);

        for (const painter of this.overlays.values()) {
            ctx.save();
            painter(ctx, this);
            ctx.restore();
        }
    }

    private paintArtboard(ctx: CanvasRenderingContext2D, cssW: number, cssH: number): void {
        if (!this.viewport) return;
        const r = this.artboard.rect;
        const corners = [
            this.viewport.canvasToScreen(r.x, r.y),
            this.viewport.canvasToScreen(r.x + r.width, r.y),
            this.viewport.canvasToScreen(r.x + r.width, r.y + r.height),
            this.viewport.canvasToScreen(r.x, r.y + r.height),
        ];
        ctx.save();
        // Atenuar el exterior del artboard (regla evenodd)
        ctx.beginPath();
        ctx.rect(0, 0, cssW, cssH);
        ctx.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
        ctx.fill('evenodd');

        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillText(`${r.width} × ${r.height}`, corners[0].x, corners[0].y - 6);
        ctx.restore();
    }

    // ── Cuentagotas (gl.readPixels — sin window.EyeDropper) ──────────────

    /** Color compuesto (fondo + capas visibles) bajo un punto en px CSS. */
    public pickColor(cssX: number, cssY: number): string {
        const { pixels: px } = this.pickPatch(cssX, cssY, 0);
        return '#' + [px[0], px[1], px[2]].map(v => v.toString(16).padStart(2, '0')).join('');
    }

    /** Descarta el snapshot del cuentagotas (p.ej. al desactivar la herramienta). */
    public releaseColorSnapshot(): void {
        this.colorSnapshot = null;
    }

    /**
     * Garantiza un snapshot vigente del framebuffer compuesto. Sólo cuando el
     * contenido cambió se fuerza un frame y se lee todo el buffer de una vez
     * (el drawing buffer sólo es legible en la misma tarea en que se dibujó).
     */
    private ensureColorSnapshot(): { w: number; h: number; px: Uint8Array } {
        const pending = this.allDirty || this.dirtyLayers.size > 0 || this.lives.length > 0 || this.floatingDirty;
        if (this.colorSnapshot && !pending) return this.colorSnapshot;
        // Hay cambios pendientes (o no hay snapshot): dibujar y leer en la misma tarea
        this.renderFrame();
        if (this.colorSnapshot) return this.colorSnapshot;
        const w = this.glCanvas.width, h = this.glCanvas.height;
        const px = this.renderer.readPixels(null, 0, 0, w, h);
        this.colorSnapshot = { w, h, px };
        return this.colorSnapshot;
    }

    /**
     * Parche (2r+1)² de píxeles de dispositivo centrado en un punto CSS, en orden
     * de filas de arriba hacia abajo (RGBA). Para la lupa del cuentagotas.
     * Lee del snapshot CPU: O(r²) por llamada, sin sincronizar con la GPU.
     * Los píxeles fuera del framebuffer quedan transparentes.
     */
    public pickPatch(cssX: number, cssY: number, r: number): { size: number; pixels: Uint8Array } {
        const snap = this.ensureColorSnapshot();
        const dpr = window.devicePixelRatio || 1;
        const size = 2 * r + 1;
        const cx = Math.floor(cssX * dpr);
        const cy = Math.floor(cssY * dpr);
        const out = new Uint8Array(size * size * 4);
        for (let j = 0; j < size; j++) {
            const sy = cy - r + j;                 // fila de pantalla (arriba → abajo)
            if (sy < 0 || sy >= snap.h) continue;
            const glRow = snap.h - 1 - sy;         // readPixels: origen abajo
            for (let i = 0; i < size; i++) {
                const sx = cx - r + i;
                if (sx < 0 || sx >= snap.w) continue;
                const src = (glRow * snap.w + sx) * 4;
                const dst = (j * size + i) * 4;
                out[dst] = snap.px[src];
                out[dst + 1] = snap.px[src + 1];
                out[dst + 2] = snap.px[src + 2];
                out[dst + 3] = snap.px[src + 3];
            }
        }
        return { size, pixels: out };
    }

    // ── Render fuera de pantalla (export / timelapse por artboard) ───────

    /**
     * Renderiza una región del mundo a un canvas 2D de W×H, por tiles si excede el
     * tamaño máximo (≈ Tile Exports de Concepts). Requiere datos/imágenes cargados.
     */
    public renderRegionToCanvas(
        region: ArtboardRect,
        W: number,
        H: number,
        opts: RegionRenderOptions = {},
        out?: HTMLCanvasElement,
    ): HTMLCanvasElement {
        const scene = opts.scene ?? this.scene;
        const background = opts.background === undefined ? scene.background : opts.background;
        const tile = Math.min(opts.tileSize ?? 2048, this.renderer.maxTextureSize);

        const canvas = out ?? document.createElement('canvas');
        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        const ctx2d = canvas.getContext('2d')!;

        const tw = Math.min(tile, W);
        const th = Math.min(tile, H);
        const surface = this.renderer.createSurface(tw, th);
        if (!this.composeTarget) this.composeTarget = new RenderTexture(this.renderer.gl, tw, th);
        this.composeTarget.resize(tw, th);

        const baseCam = WebGL2Renderer.regionCamera(region, W, H);
        const imgData = ctx2d.createImageData(tw, th);

        for (let ty = 0; ty < H; ty += th) {
            for (let tx = 0; tx < W; tx += tw) {
                const cw = Math.min(tw, W - tx);
                const ch = Math.min(th, H - ty);
                const camera = Mat2DUtils.multiply([1, 0, 0, 1, -tx, -ty], baseCam);
                const inv = Mat2DUtils.invert(camera);
                const regionWorld = boundsOfScreen(inv, cw, ch);

                const layers: Array<{ tex: WebGLTexture; opacity: number }> = [];
                for (const l of scene.layers) {
                    if (!l.visible) continue;
                    const target = surface.layer(l.index);
                    const items = scene.queryLayer(l.index, regionWorld);
                    this.renderer.renderLayerItems(surface, target, items, camera, { cache: this.geometry, region: regionWorld });
                    layers.push({ tex: target.texture, opacity: l.opacity });
                }
                this.renderer.compose(this.composeTarget.fbo, tw, th, background, layers);

                // readPixels: filas de abajo hacia arriba → voltear
                const px = this.renderer.readPixels(this.composeTarget.fbo, 0, th - ch, cw, ch);
                const data = cw === tw && ch === th ? imgData : ctx2d.createImageData(cw, ch);
                const rowBytes = cw * 4;
                for (let row = 0; row < ch; row++) {
                    const src = (ch - 1 - row) * rowBytes;
                    data.data.set(px.subarray(src, src + rowBytes), row * rowBytes);
                }
                if (!background) unpremultiply(data.data);
                ctx2d.putImageData(data, tx, ty);
            }
        }

        surface.dispose();
        this.renderer.gl.bindFramebuffer(this.renderer.gl.FRAMEBUFFER, null);
        // El estado de pantalla debe redibujarse
        this.invalidateAll();
        return canvas;
    }

    /** Fuerza la carga de texturas de imágenes de la escena y espera a que terminen. */
    public async preloadImages(scene: Scene = this.scene): Promise<void> {
        const pending = scene.items.filter(i => i.kind === 'image');
        if (pending.length === 0) return;
        const dummy = this.renderer.createSurface(1, 1);
        const target = dummy.layer(0);
        for (let attempt = 0; attempt < 200; attempt++) {
            let missing = 0;
            for (const it of pending) {
                if (!this.renderer.drawImageItem(target, it, [1, 0, 0, 1, 0, 0])) missing++;
            }
            if (missing === 0) break;
            await new Promise(r => setTimeout(r, 25));
        }
        dummy.dispose();
    }

    /** Ítem de escena bajo un punto del mundo (de arriba hacia abajo, capa activa primero). */
    public hitTestItems(worldX: number, worldY: number, layer: number | null = null): SceneItem | null {
        const region: BoundingBox = { minX: worldX, minY: worldY, maxX: worldX, maxY: worldY };
        const layers = [...this.scene.layers].reverse();
        for (const l of layers) {
            if (layer !== null && l.index !== layer) continue;
            const items = this.scene.queryLayer(l.index, region);
            if (items.length > 0) return items[items.length - 1];
        }
        return null;
    }
}

function layerSignature(items: SceneItem[]): string {
    // Hash FNV-1a incremental (evita construir strings gigantes)
    let h = 0x811c9dc5;
    const mix = (s: string) => {
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
    };
    for (const it of items) {
        mix(it.geometryKey);
        if (it.matrix) mix(it.matrix.map(v => v.toFixed(4)).join(','));
        mix('|');
    }
    return `${items.length}:${(h >>> 0).toString(16)}`;
}

function boundsOfScreen(inv: ArrayLike<number>, W: number, H: number): BoundingBox {
    const pts = [
        Mat2DUtils.apply(inv, 0, 0), Mat2DUtils.apply(inv, W, 0),
        Mat2DUtils.apply(inv, 0, H), Mat2DUtils.apply(inv, W, H),
    ];
    return {
        minX: Math.min(pts[0].x, pts[1].x, pts[2].x, pts[3].x),
        minY: Math.min(pts[0].y, pts[1].y, pts[2].y, pts[3].y),
        maxX: Math.max(pts[0].x, pts[1].x, pts[2].x, pts[3].x),
        maxY: Math.max(pts[0].y, pts[1].y, pts[2].y, pts[3].y),
    };
}

function unpremultiply(d: Uint8ClampedArray): void {
    for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        if (a === 0 || a === 255) continue;
        const k = 255 / a;
        d[i] = Math.min(255, d[i] * k);
        d[i + 1] = Math.min(255, d[i + 1] * k);
        d[i + 2] = Math.min(255, d[i + 2] * k);
    }
}
