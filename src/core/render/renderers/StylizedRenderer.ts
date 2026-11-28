// src/core/render/renderers/StylizedRenderer.ts
import type { IBrushRenderer } from './IBrushRenderer';
import { WeightedStabilizer } from './IBrushRenderer';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { BasePoint } from '../../../input/InputManager';
import type { StampSink } from '../gpu/StampSink';
import { CatmullRom } from '../../math/CatmullRom';

export class StylizedRenderer implements IBrushRenderer {
    private stabilizer = new WeightedStabilizer();

    public beginStroke(_profile: IBrushProfile, _color: string, startPt: BasePoint): void {
<<<<<<< HEAD
        this.stabilizer.reset(startPt);
=======
        this.inputBuffer = [startPt];
>>>>>>> develop
    }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 12, data);
    }

    public stamp() { }

    // Preview en vivo = mismo trazo afilado que el final (taper recalculado en cada
    // movimiento, como Concepts/Procreate). Así el último frame en vivo coincide 1:1
    // con el resultado al soltar, sin el "salto" del antiguo preview de grosor fijo.
    public drawMoveLive(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        if (points.length < 2) return;
        sink.clear();
        this._drawTapered(sink, profile, points);
    }

    public endStroke(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        this.stabilizer.reset();
        sink.clear();
        this._drawTapered(sink, profile, points);
    }

<<<<<<< HEAD
    private _drawTapered(sink: StampSink, profile: IBrushProfile, points: BasePoint[]): void {
=======
    // === FIX CRÍTICO: Aislar la simulación en el offCtx ===
    public rebuildStroke(ctx: CanvasRenderingContext2D, profile: IBrushProfile, _color: string, _points: StrokePoint[], helpers: RebuildHelpers): void {
        const offCtx = helpers.getOffscreenCanvas(ctx.canvas.width, ctx.canvas.height);

        // Simular en el entorno aislado (aquí su endStroke hará clearRect sin dañar la capa real)
        helpers.simulateDrawing(offCtx);

        // Volcar el resultado final limpio
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.globalCompositeOperation = profile.blendMode;
        ctx.drawImage(offCtx.canvas, 0, 0);
        ctx.restore();

        offCtx.clearRect(0, 0, offCtx.canvas.width, offCtx.canvas.height);
    }

    private _drawTapered(ctx: CanvasRenderingContext2D, profile: IBrushProfile, color: string, points: BasePoint[]): void {
>>>>>>> develop
        if (points.length === 0) return;
        if (points.length === 1) {
            sink.circles([points[0].x, points[0].y, profile.baseSize / 2], profile.baseOpacity);
            return;
        }

        const spacing = Math.max(1.0, profile.baseSize * 0.05);
        const smoothPoints: { x: number, y: number }[] = [];

        for (let i = 0; i < points.length - 1; i++) {
            const p0 = i > 0 ? points[i - 1] : points[i];
            const p1 = points[i];
            const p2 = points[i + 1];
            const p3 = i < points.length - 2 ? points[i + 2] : p2;

            const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const steps = Math.max(1, Math.floor(dist / spacing));

            for (let j = 0; j < steps; j++) {
                const t = j / steps;
                smoothPoints.push(CatmullRom.evaluate(p0 as any, p1 as any, p2 as any, p3 as any, t));
            }
        }
        smoothPoints.push(points[points.length - 1]);

        const dists = [0];
        let totalDist = 0;
        for (let i = 1; i < smoothPoints.length; i++) {
            const dx = smoothPoints[i].x - smoothPoints[i - 1].x;
            const dy = smoothPoints[i].y - smoothPoints[i - 1].y;
            totalDist += Math.sqrt(dx * dx + dy * dy);
            dists.push(totalDist);
        }

        const maxTaper = profile.baseSize * 4.5;
        const startTaper = Math.min(maxTaper, totalDist * 0.35);
        const endTaper = Math.min(maxTaper, totalDist * 0.45);

        const circles: number[] = [];
        for (let i = 0; i < smoothPoints.length; i++) {
            const pt = smoothPoints[i];
            const d = dists[i];

            let factor = 1.0;
            if (d < startTaper) {
                factor = d / startTaper;
            } else if (d > totalDist - endTaper) {
                factor = (totalDist - d) / endTaper;
            }

            factor = Math.sin(factor * (Math.PI / 2));

            const radius = Math.max(0.5, (profile.baseSize / 2) * factor);
            circles.push(pt.x, pt.y, radius);
        }

        // Una sola "fill()" en el original → unión con opacidad uniforme
        sink.circles(circles, profile.baseOpacity);
    }
}
