// src/core/render/renderers/BasicRenderer.ts
import type { IBrushRenderer } from './IBrushRenderer';
import { WeightedStabilizer } from './IBrushRenderer';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { BasePoint } from '../../../input/InputManager';
import type { StampSink, TipSource } from '../gpu/StampSink';
import { BezierEasing } from '../../math/BezierEasing';

// [FIX] PRNG determinista para el grano del lápiz.
// Elimina la dependencia de Math.random() para que el Ctrl+Z sea fiel 1:1.
class SeededRNG {
    private s: number;
    constructor(seed: number) { this.s = (seed | 0) || 1; }
    next(): number {
        let x = this.s;
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        this.s = x;
        return (x >>> 0) / 0xFFFFFFFF;
    }
}

export class BasicRenderer implements IBrushRenderer {
    private tipCanvas: HTMLCanvasElement;
    private tipCtx: CanvasRenderingContext2D;
    private readonly TEXTURE_THRESHOLD = 3.0;

    private tipKey = '';
    private stabilizer = new WeightedStabilizer();

    constructor() {
        this.tipCanvas = document.createElement('canvas');
        this.tipCtx = this.tipCanvas.getContext('2d', { willReadFrequently: true })!;
    }

    public forceInvalidateTip(): void {
        this.tipKey = '';
    }

    // La punta se sigue generando en CPU (grano de lápiz determinista) y se sube
    // como textura GPU identificada por su clave (≈ GrainTexture de Concepts).
    public updateTip(profile: IBrushProfile, color: string): void {
        const key = `basic|${color}|${profile.baseSize}|${profile.angle}|${profile.aspectRatio}|${profile.textureType ?? ''}`;
        if (key === this.tipKey) return;
        this.tipKey = key;

        const size = Math.max(64, profile.baseSize * 2);
        this.tipCanvas.width = size;
        this.tipCanvas.height = size;
        const cx = size / 2;
        const cy = size / 2;

        this.tipCtx.clearRect(0, 0, size, size);
        this.tipCtx.save();
        this.tipCtx.translate(cx, cy);
        this.tipCtx.rotate((profile.angle * Math.PI) / 180);

        if (profile.textureType === 'pencil-grain') {
            const grad = this.tipCtx.createRadialGradient(0, 0, 0, 0, 0, cx);
            const colorRGB = this.hexToRgb(color);
            grad.addColorStop(0, `rgba(${colorRGB}, 1)`);
            grad.addColorStop(0.5, `rgba(${colorRGB}, 0.5)`);
            grad.addColorStop(1, `rgba(${colorRGB}, 0)`);
            this.tipCtx.fillStyle = grad;
            this.tipCtx.beginPath();
            this.tipCtx.ellipse(0, 0, cx * profile.aspectRatio, cx, 0, 0, Math.PI * 2);
            this.tipCtx.fill();

            const colorNum = parseInt(color.replace('#', ''), 16) || 0;
            const rng = new SeededRNG(colorNum ^ (Math.round(size) * 7919));

            const imgData = this.tipCtx.getImageData(0, 0, size, size);
            const data = imgData.data;
            for (let i = 0; i < data.length; i += 4) {
                if (rng.next() > 0.6) data[i + 3] *= 0.2;
            }
            this.tipCtx.putImageData(imgData, 0, 0);
        } else {
            this.tipCtx.fillStyle = color;
            this.tipCtx.beginPath();
            this.tipCtx.ellipse(0, 0, cx * profile.aspectRatio, cx, 0, 0, Math.PI * 2);
            this.tipCtx.fill();
        }
        this.tipCtx.restore();
    }

    private hexToRgb(hex: string): string {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}` : '0, 0, 0';
    }

<<<<<<< HEAD
    public beginStroke(_profile: IBrushProfile, _color: string, startPt: BasePoint): void {
        this.stabilizer.reset(startPt);
=======
    // === Inicializamos el buffer al empezar a dibujar ===
    public beginStroke(_profile: IBrushProfile, _color: string, startPt: BasePoint): void {
        this.inputBuffer = [startPt];
>>>>>>> develop
    }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        // Default de 8 por si el perfil (Lápiz) no define 'stabilizerWindow'
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 8, data);
    }

    public stamp(sink: StampSink, profile: IBrushProfile, _color: string, x: number, y: number, rawPressure: number): void {
        const p1y = profile.physics?.pressureCurve?.p1y ?? 0.333;
        const p2y = profile.physics?.pressureCurve?.p2y ?? 0.667;

        // 1. Mapear presión
        const mappedPressure = BezierEasing.evaluate(rawPressure, p1y, p2y);

        // 2. INTERPOLACIÓN DE TAMAÑO
        const sizeMin = profile.pressureSizeMin ?? 0.0;
        const sizeMax = profile.pressureSizeMax ?? 1.0;
        const finalSize = Math.max(0.5, profile.baseSize * (sizeMin + (sizeMax - sizeMin) * mappedPressure));

        // 3. INTERPOLACIÓN DE OPACIDAD
        const opMin = profile.pressureOpacityMin ?? 0.0;
        const opMax = profile.pressureOpacityMax ?? 1.0;
        const currentOpacityMultiplier = opMin + (opMax - opMin) * mappedPressure;

        // 4. INTERPOLACIÓN DE FLUJO
        const flowMin = profile.pressureFlowMin ?? 1.0;
        const flowMax = profile.pressureFlowMax ?? 1.0;
        const baseFlow = profile.baseFlow ?? profile.physics?.flow ?? 1.0;
        const dynamicFlow = baseFlow * (flowMin + (flowMax - flowMin) * mappedPressure);

        // 5. OPACIDAD FINAL (techo 92% estilo Procreate) + escudo anti-solarización
        const maxOpacityLimit = 0.92;
        const rawOpacity = profile.baseOpacity * maxOpacityLimit * currentOpacityMultiplier * dynamicFlow;
        if (rawOpacity < 0.005) return;
        const stampOpacity = Math.max(0.025, Math.min(1, rawOpacity));

        if (finalSize < this.TEXTURE_THRESHOLD && profile.textureType === 'solid') {
            sink.ellipse(
                x, y,
                (finalSize / 2) * profile.aspectRatio, finalSize / 2,
                (profile.angle * Math.PI) / 180,
                stampOpacity,
            );
            return;
        }

        const halfSize = finalSize / 2;
        const tip: TipSource = { key: this.tipKey, canvas: this.tipCanvas };
        sink.tip(tip, x, y, halfSize, halfSize, 0, stampOpacity);
    }

    public endStroke(): void {
        this.stabilizer.reset();
    }
<<<<<<< HEAD
}
=======

    public rebuildStroke(ctx: CanvasRenderingContext2D, profile: IBrushProfile, _color: string, _points: StrokePoint[], helpers: any): void {
        if (profile.blendMode === 'destination-out') {
            // El borrador debe ir directo al contexto real para "comerse" los píxeles
            ctx.save();
            ctx.globalAlpha = 1.0;
            ctx.globalCompositeOperation = 'source-over';
            helpers.simulateDrawing(ctx);
            ctx.restore();
        } else {
            // El lápiz normal usa Two-Pass para acumular opacidad limpiamente
            const offCtx = helpers.getOffscreenCanvas(ctx.canvas.width, ctx.canvas.height);
            helpers.simulateDrawing(offCtx);

            ctx.save();
            ctx.globalAlpha = 1.0;
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(offCtx.canvas, 0, 0);
            ctx.restore();

            offCtx.clearRect(0, 0, offCtx.canvas.width, offCtx.canvas.height);
        }
    }
}
>>>>>>> develop
