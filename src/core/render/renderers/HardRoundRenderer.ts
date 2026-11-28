// src/core/render/renderers/HardRoundRenderer.ts
import type { IBrushRenderer } from './IBrushRenderer';
import { WeightedStabilizer } from './IBrushRenderer';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { BasePoint } from '../../../input/InputManager';
import type { StampSink } from '../gpu/StampSink';
import { BezierEasing } from '../../math/BezierEasing';

export class HardRoundRenderer implements IBrushRenderer {
    private stabilizer = new WeightedStabilizer();

    public beginStroke(_profile: IBrushProfile, _color: string, startPt: BasePoint): void {
<<<<<<< HEAD
        this.stabilizer.reset(startPt);
=======
        this.inputBuffer = [startPt];
>>>>>>> develop
    }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 2, data);
    }

    // === EL STAMP PROCEDURAL (SDF circular en GPU) ===
    public stamp(sink: StampSink, profile: IBrushProfile, _color: string, x: number, y: number, rawPressure: number): void {
        const p1y = profile.physics?.pressureCurve?.p1y ?? 0.333;
        const p2y = profile.physics?.pressureCurve?.p2y ?? 0.667;

        // 1. Curva Bezier (Diagonal lineal = respuesta 1 a 1)
        const mappedPressure = BezierEasing.evaluate(rawPressure, p1y, p2y);

        // 2. LÍMITES DE FLUJO
        const flowMin = profile.pressureFlowMin ?? 0.0;
        const flowMax = profile.pressureFlowMax ?? 1.0;
        const baseFlow = profile.baseFlow ?? profile.physics?.flow ?? 1.0;

        // 3. INTERPOLACIÓN DE FLUJO
        const dynamicFlow = baseFlow * (flowMin + (flowMax - flowMin) * mappedPressure);

        // 4. OPACIDAD FINAL + escudo anti-solarización (se conserva el piso del 2.5%)
        const rawOpacity = dynamicFlow * profile.baseOpacity;
        if (rawOpacity < 0.005) return;
        const stampOpacity = Math.max(0.025, Math.min(1, rawOpacity));

        const radius = profile.baseSize / 2;
        sink.ellipse(x, y, radius, radius, 0, stampOpacity);
    }

    public endStroke(): void {
        this.stabilizer.reset();
    }
<<<<<<< HEAD
}
=======

    // Reconstrucción Two-Pass (Aísla la superposición de opacidades)
    public rebuildStroke(ctx: CanvasRenderingContext2D, _profile: IBrushProfile, _color: string, _points: StrokePoint[], helpers: any): void {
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
>>>>>>> develop
