// src/core/math/Mat2D.ts
//
// Matrices afines 2D en el mismo formato que usa el historial: [a, b, c, d, e, f]
//   x' = a·x + c·y + e
//   y' = b·x + d·y + f
// (idéntico a DOMMatrix / CanvasRenderingContext2D.transform)

import type { BoundingBox } from './BoundingBox';

export type Mat2D = [number, number, number, number, number, number];

export const IDENTITY: Readonly<Mat2D> = [1, 0, 0, 1, 0, 0];

export const Mat2DUtils = {
    identity(): Mat2D {
        return [1, 0, 0, 1, 0, 0];
    },

    isIdentity(m: ArrayLike<number>): boolean {
        return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
    },

    fromDOM(m: DOMMatrix | DOMMatrixReadOnly): Mat2D {
        return [m.a, m.b, m.c, m.d, m.e, m.f];
    },

    /** out = A × B  (aplica B primero, luego A) */
    multiply(A: ArrayLike<number>, B: ArrayLike<number>): Mat2D {
        return [
            A[0] * B[0] + A[2] * B[1],
            A[1] * B[0] + A[3] * B[1],
            A[0] * B[2] + A[2] * B[3],
            A[1] * B[2] + A[3] * B[3],
            A[0] * B[4] + A[2] * B[5] + A[4],
            A[1] * B[4] + A[3] * B[5] + A[5],
        ];
    },

    invert(m: ArrayLike<number>): Mat2D {
        const det = m[0] * m[3] - m[1] * m[2];
        if (Math.abs(det) < 1e-12) return [1, 0, 0, 1, 0, 0];
        const inv = 1 / det;
        return [
            m[3] * inv,
            -m[1] * inv,
            -m[2] * inv,
            m[0] * inv,
            (m[2] * m[5] - m[3] * m[4]) * inv,
            (m[1] * m[4] - m[0] * m[5]) * inv,
        ];
    },

    apply(m: ArrayLike<number>, x: number, y: number): { x: number; y: number } {
        return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
    },

    /** Escala media (raíz del determinante) — para AA y LOD. */
    scaleOf(m: ArrayLike<number>): number {
        return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    },

    transformBBox(b: BoundingBox, m: ArrayLike<number> | null | undefined): BoundingBox {
        if (!m || Mat2DUtils.isIdentity(m)) return { ...b };
        const xs = [
            m[0] * b.minX + m[2] * b.minY + m[4],
            m[0] * b.maxX + m[2] * b.minY + m[4],
            m[0] * b.minX + m[2] * b.maxY + m[4],
            m[0] * b.maxX + m[2] * b.maxY + m[4],
        ];
        const ys = [
            m[1] * b.minX + m[3] * b.minY + m[5],
            m[1] * b.maxX + m[3] * b.minY + m[5],
            m[1] * b.minX + m[3] * b.maxY + m[5],
            m[1] * b.maxX + m[3] * b.maxY + m[5],
        ];
        return {
            minX: Math.min(xs[0], xs[1], xs[2], xs[3]),
            minY: Math.min(ys[0], ys[1], ys[2], ys[3]),
            maxX: Math.max(xs[0], xs[1], xs[2], xs[3]),
            maxY: Math.max(ys[0], ys[1], ys[2], ys[3]),
        };
    },

    /**
     * Convierte una afín 2D a mat3 column-major (para uniformMatrix3fv).
     */
    toMat3(m: ArrayLike<number>, out: Float32Array = new Float32Array(9)): Float32Array {
        out[0] = m[0]; out[1] = m[1]; out[2] = 0;
        out[3] = m[2]; out[4] = m[3]; out[5] = 0;
        out[6] = m[4]; out[7] = m[5]; out[8] = 1;
        return out;
    },
};
