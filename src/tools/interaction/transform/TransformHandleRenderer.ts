// src/tools/interaction/transform/TransformHandleRenderer.ts
//
// Responsabilidad ÚNICA: dibujar los controles del handle en el overlay 2D.
//
// V1 (WebGL2): el contenido seleccionado ya no se vuelca desde un sandbox 2D;
// el motor lo dibuja como "selección flotante" en su propio FBO con la matriz
// del gesto (equivalente a SelectionTransformEditor de Concepts). Aquí sólo se
// pintan los controles, en px CSS de pantalla, con tamaño constante a cualquier
// zoom. Las constantes HANDLE_* las comparte TransformGestureHandler.

import type { BoundingBox } from '../../../core/math/BoundingBox';

/** Tamaños en px de pantalla (CSS). */
export const HANDLE_SCALE_R = 6;
export const HANDLE_ROTATE_R = 5;
export const HANDLE_ROTATE_OFFSET = 20;

export type WorldToScreen = (x: number, y: number) => { x: number; y: number };

export class TransformHandleRenderer {
    /**
     * Dibuja el rectángulo punteado, las manijas de escala en cada vértice,
     * y los puntos de rotación desplazados hacia el exterior diagonal.
     *
     *   [R]·····[R]
     *    · [bbox] ·       R = círculo rojo de rotación (fuera del bbox)
     *   [R]·····[R]       □ = círculo blanco de escala (sobre el vértice)
     */
    public drawHandle(
        g: CanvasRenderingContext2D,
        m: ArrayLike<number>,
        bbox: BoundingBox | null,
        toScreen: WorldToScreen,
        viewW: number,
        viewH: number,
    ): void {
        if (!bbox) return;
        const { minX, minY, maxX, maxY } = bbox;

        const pts = [
            { x: minX, y: minY }, { x: maxX, y: minY },
            { x: maxX, y: maxY }, { x: minX, y: maxY },
        ].map(p => toScreen(
            p.x * m[0] + p.y * m[2] + m[4],
            p.x * m[1] + p.y * m[3] + m[5],
        ));

        g.save();

        // ── 1. Tinte interior ─────────────────────────────────────────────
        tracePolygon(g, pts);
        g.fillStyle = 'rgba(0, 168, 255, 0.05)';
        g.fill();

        // ── 2. Guías proyectadas hasta los bordes de la vista ─────────────
        g.save();
        g.strokeStyle = 'rgba(0, 168, 255, 0.22)';
        g.lineWidth = 0.75;
        g.setLineDash([4, 6]);
        for (let i = 0; i < 4; i++) {
            const a = pts[i], b = pts[(i + 1) % 4];
            const sdx = b.x - a.x, sdy = b.y - a.y;
            const ts: number[] = [];
            if (Math.abs(sdx) > 0.001) ts.push(-a.x / sdx, (viewW - a.x) / sdx);
            if (Math.abs(sdy) > 0.001) ts.push(-a.y / sdy, (viewH - a.y) / sdy);
            if (ts.length === 0) continue;
            const tMin = Math.min(...ts), tMax = Math.max(...ts);
            g.beginPath();
            g.moveTo(a.x + sdx * tMin, a.y + sdy * tMin);
            g.lineTo(a.x, a.y);
            g.moveTo(b.x, b.y);
            g.lineTo(a.x + sdx * tMax, a.y + sdy * tMax);
            g.stroke();
        }
        g.restore();

        // ── 3. Rectángulo punteado ────────────────────────────────────────
        tracePolygon(g, pts);
        g.lineWidth = 1.5;
        g.strokeStyle = '#00a8ff';
        g.setLineDash([6, 6]);
        g.stroke();
        g.setLineDash([]);

        // ── 4. Centro (pivote) ────────────────────────────────────────────
        const cx = (pts[0].x + pts[2].x) / 2;
        const cy = (pts[0].y + pts[2].y) / 2;
        g.beginPath();
        g.arc(cx, cy, 3, 0, Math.PI * 2);
        g.fillStyle = '#00a8ff';
        g.fill();

        // ── 5. Handles por esquina ────────────────────────────────────────
        for (const p of pts) {
            const dx = p.x - cx, dy = p.y - cy;
            const len = Math.hypot(dx, dy);
            const nx = len > 0 ? dx / len : 0;
            const ny = len > 0 ? dy / len : 0;
            const rx = p.x + nx * HANDLE_ROTATE_OFFSET;
            const ry = p.y + ny * HANDLE_ROTATE_OFFSET;

            g.beginPath();
            g.moveTo(p.x, p.y);
            g.lineTo(rx, ry);
            g.strokeStyle = 'rgba(231, 76, 60, 0.4)';
            g.lineWidth = 1;
            g.stroke();

            g.beginPath();
            g.arc(rx, ry, HANDLE_ROTATE_R, 0, Math.PI * 2);
            g.fillStyle = 'rgba(231, 76, 60, 0.9)';
            g.strokeStyle = '#ffffff';
            g.lineWidth = 1.5;
            g.fill();
            g.stroke();

            g.beginPath();
            g.arc(p.x, p.y, HANDLE_SCALE_R, 0, Math.PI * 2);
            g.fillStyle = '#ffffff';
            g.strokeStyle = '#00a8ff';
            g.lineWidth = 2;
            g.fill();
            g.stroke();
        }

        g.restore();
    }
}

function tracePolygon(g: CanvasRenderingContext2D, pts: { x: number; y: number }[]): void {
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
    g.closePath();
}
