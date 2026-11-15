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
        this.stabilizer.reset(startPt);
    }

    public transformInput(profile: IBrushProfile, data: BasePoint): BasePoint {
        return this.stabilizer.apply(profile.physics?.stabilizerWindow ?? 12, data);
    }

    public stamp() { }

    // Preview en vivo: trazo de grosor constante (0.65 × size) — como la versión Canvas2D,
    // pero expresado como unión de círculos para no acumular opacidad en solapes.
    public drawMoveLive(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        if (points.length < 2) return;
        sink.clear();

        const radius = Math.max(0.5, (profile.baseSize * 0.65) / 2);
        const spacing = Math.max(0.75, radius * 0.35);
        const circles: number[] = [];

        // Misma curva que el quadraticCurveTo por puntos medios del original
        let prevX = points[0].x, prevY = points[0].y;
        circles.push(prevX, prevY, radius);
        for (let i = 1; i < points.length; i++) {
            const cx = points[i - 1].x, cy = points[i - 1].y;
            const ex = i === points.length - 1 ? points[i].x : (points[i].x + points[i - 1].x) / 2;
            const ey = i === points.length - 1 ? points[i].y : (points[i].y + points[i - 1].y) / 2;
            const len = Math.hypot(cx - prevX, cy - prevY) + Math.hypot(ex - cx, ey - cy);
            const steps = Math.max(1, Math.ceil(len / spacing));
            for (let s = 1; s <= steps; s++) {
                const t = s / steps;
                const it = 1 - t;
                const x = it * it * prevX + 2 * it * t * cx + t * t * ex;
                const y = it * it * prevY + 2 * it * t * cy + t * t * ey;
                circles.push(x, y, radius);
            }
            prevX = ex; prevY = ey;
        }

        sink.circles(circles, profile.baseOpacity);
    }

    public endStroke(sink: StampSink, profile: IBrushProfile, _color: string, points: BasePoint[]): void {
        this.stabilizer.reset();
        sink.clear();
        this._drawTapered(sink, profile, points);
    }

    private _drawTapered(sink: StampSink, profile: IBrushProfile, points: BasePoint[]): void {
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
