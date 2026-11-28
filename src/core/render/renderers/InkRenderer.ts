// src/core/render/renderers/InkRenderer.ts
//
// Pluma de tinta procedural. En V1 el óvalo + fibras (felt tip) se evalúa como
// SDF en el fragment shader (modo INK): las fibras se recortan analíticamente,
// lo que elimina el offscreen por stamp y el bug histórico de gris a tamaños grandes.

import type { IBrushRenderer } from './IBrushRenderer';
import { WeightedStabilizer } from './IBrushRenderer';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { BasePoint } from '../../../input/InputManager';
import type { InkFiber, StampSink } from '../gpu/StampSink';
import { BezierEasing } from '../../math/BezierEasing';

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

export class InkRenderer implements IBrushRenderer {
    // Fibras normalizadas precalculadas — independientes del tamaño
    private fiberOffsets: InkFiber[] = [];
    private fiberKey = '';

    private lastColor: string = '';
    private lastAngle: number = -999;
    private lastAspect: number = -1;

    private stabilizer = new WeightedStabilizer();

    constructor() {
        this._buildFibers('#000000');
    }

    public forceInvalidateTip(): void {
        this.lastColor = '';
        this.lastAngle = -999;
        this.lastAspect = -1;
    }

    public updateTip(profile: IBrushProfile, color: string): void {
        if (
            color === this.lastColor &&
            profile.angle === this.lastAngle &&
            profile.aspectRatio === this.lastAspect
        ) return;

        this.lastColor = color;
        this.lastAngle = profile.angle;
        this.lastAspect = profile.aspectRatio;

        this._buildFibers(color);
    }

    private _buildFibers(color: string): void {
        // Seed basado en color — mismo color → mismas fibras siempre
        const colorNum = parseInt(color.replace('#', ''), 16) || 0;
        const rng = new SeededRNG(colorNum ^ 7919);

        const fiberCount = 5;
        this.fiberOffsets = [];

        for (let i = 0; i < fiberCount; i++) {
            const t = (i / fiberCount) * 2 - 1;
            const jitter = (rng.next() - 0.5) * (1 / fiberCount);
            const nx = (t + jitter) * 0.82; // normalizado ∈ [-0.82, 0.82]

            if (Math.abs(nx) >= 1) continue;

            this.fiberOffsets.push({
                nx,
                fiberWidth: 0.4 + rng.next() * 0.6 * (1 - Math.abs(t) * 0.4),
                lengthRatio: 0.55 + rng.next() * 0.35,
                offsetY: (rng.next() - 0.5) * 0.25,
            });
        }
        this.fiberKey = `ink|${color}`;
    }

    public beginStroke(_p: IBrushProfile, _c: string, startPt: BasePoint): void {
        this.stabilizer.reset(startPt);
    }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 8, data);
    }

    public stamp(
        sink: StampSink,
        profile: IBrushProfile,
        _color: string,
        x: number,
        y: number,
        rawPressure: number
    ): void {
        const p1y = profile.physics?.pressureCurve?.p1y ?? 0.1;
        const p2y = profile.physics?.pressureCurve?.p2y ?? 0.5;

        // 1. Mapeamos la presión con la curva de la pluma (Cóncava)
        const mappedPressure = BezierEasing.evaluate(rawPressure, p1y, p2y);

        // 2. INTERPOLACIÓN DE TAMAÑO
        const sizeMin = profile.pressureSizeMin ?? 0.0;
        const sizeMax = profile.pressureSizeMax ?? 1.0;
        const finalSize = Math.max(0.5, profile.baseSize * (sizeMin + (sizeMax - sizeMin) * mappedPressure));

        const radiusY = finalSize / 2;
        const radiusX = radiusY * profile.aspectRatio;

        // 3. INTERPOLACIÓN DE OPACIDAD
        const opMin = profile.pressureOpacityMin ?? 0.0;
        const opMax = profile.pressureOpacityMax ?? 1.0;
        const currentOpacityMultiplier = opMin + (opMax - opMin) * mappedPressure;

        // 4. INTERPOLACIÓN DE FLUJO
        const flowMin = profile.pressureFlowMin ?? 1.0;
        const flowMax = profile.pressureFlowMax ?? 1.0;
        const baseFlow = profile.baseFlow ?? profile.physics?.flow ?? 1.0;
        const dynamicFlow = baseFlow * (flowMin + (flowMax - flowMin) * mappedPressure);

        // 5. OPACIDAD FINAL Y ESCUDO ANTI-SOLARIZACIÓN
        const rawOpacity = profile.baseOpacity * currentOpacityMultiplier * dynamicFlow;
        if (rawOpacity < 0.005) return;
        const stampOpacity = Math.max(0.025, Math.min(1, rawOpacity));

        const rotation = (profile.angle * Math.PI) / 180;

        if (radiusX <= 2.0) {
            sink.ellipse(x, y, radiusX, radiusY, rotation, stampOpacity);
            return;
        }

        sink.ink(this.fiberKey, this.fiberOffsets, x, y, radiusX, radiusY, rotation, stampOpacity);
    }

    public endStroke(): void {
        this.stabilizer.reset();
    }
<<<<<<< HEAD
}
=======

    // InkRenderer ya usa un offscreen interno por stamp, por lo que su rebuild es One-Pass directo
    public rebuildStroke(ctx: CanvasRenderingContext2D, _profile: IBrushProfile, _color: string, _points: StrokePoint[], helpers: any): void {
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.globalCompositeOperation = 'source-over';
        helpers.simulateDrawing(ctx);
        ctx.restore();
    }
}
>>>>>>> develop
