// src/core/render/renderers/FillRenderer.ts
import type { IBrushRenderer } from './IBrushRenderer';
import { WeightedStabilizer } from './IBrushRenderer';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { BasePoint } from '../../../input/InputManager';
import type { StampSink } from '../gpu/StampSink';
import { CatmullRom } from '../../math/CatmullRom';

export class FillRenderer implements IBrushRenderer {
    private stabilizer = new WeightedStabilizer();

    public beginStroke(_profile: IBrushProfile, _color: string, startPt: BasePoint): void {
<<<<<<< HEAD
        this.stabilizer.reset(startPt);
=======
        this.inputBuffer = [startPt];
>>>>>>> develop
    }

    public stamp() { }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 6, data);
    }

    /** Contorno suavizado con Catmull-Rom (espaciado 5px) como polígono plano. */
    private _buildSmoothPolygon(points: BasePoint[]): number[] {
        const out: number[] = [];
        if (points.length === 0) return out;

        out.push(points[0].x, points[0].y);

        if (points.length < 3) {
            for (let i = 1; i < points.length; i++) out.push(points[i].x, points[i].y);
            return out;
        }

        const spacing = 5;

        for (let i = 0; i < points.length - 1; i++) {
            const p0 = i > 0 ? points[i - 1] : points[i];
            const p1 = points[i];
            const p2 = points[i + 1];
            const p3 = i < points.length - 2 ? points[i + 2] : p2;

            const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const steps = Math.max(1, Math.floor(dist / spacing));

            for (let j = 1; j <= steps; j++) {
                const t = j / steps;
                const pt = CatmullRom.evaluate(p0 as any, p1 as any, p2 as any, p3 as any, t);
                out.push(pt.x, pt.y);
            }
        }

        return out;
    }

    public drawMoveLive(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        if (points.length < 2) return;
        sink.clear();
        sink.polygon(this._buildSmoothPolygon(points), profile.baseOpacity);
    }

    public endStroke(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        this.stabilizer.reset();
        sink.clear();
        if (points.length < 3) return;
        sink.polygon(this._buildSmoothPolygon(points), profile.baseOpacity);
    }
<<<<<<< HEAD
}
=======

    // === FIX CRÍTICO: Aislar la simulación ===
    public rebuildStroke(ctx: CanvasRenderingContext2D, profile: IBrushProfile, _color: string, _points: StrokePoint[], helpers: RebuildHelpers): void {
        const offCtx = helpers.getOffscreenCanvas(ctx.canvas.width, ctx.canvas.height);

        helpers.simulateDrawing(offCtx);

        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.globalCompositeOperation = profile.blendMode;
        ctx.drawImage(offCtx.canvas, 0, 0);
        ctx.restore();

        offCtx.clearRect(0, 0, offCtx.canvas.width, offCtx.canvas.height);
    }
}
>>>>>>> develop
