// src/core/render/gpu/StrokeGeometry.ts
//
// Geometría GPU de un trazo, en coordenadas LOCALES del trazo (las mismas del
// BinarySerializer). Las transformaciones del historial (TRANSFORM, DUPLICATE_GROUP)
// se aplican como matriz de modelo en el vertex shader: mover/escalar/rotar una
// selección no vuelve a rasterizar nada (patrón SelectionTransform de Concepts).
//
// Formato de instancia (8 floats):
//   ellipse/tip/ink : [cx, cy, halfW, halfH, rotation, opacity, 0, 0]
//   capsule         : [x0, y0, x1, y1, halfWidth, opacity, 0, 0]

import type { BoundingBox } from '../../math/BoundingBox';
import type { InkFiber, StampSink, TipSource } from './StampSink';

export const FLOATS_PER_INSTANCE = 8;

export class FloatList {
    public data: Float32Array;
    public length = 0;

    constructor(initial = 64) {
        this.data = new Float32Array(initial);
    }

    public push8(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number): void {
        if (this.length + 8 > this.data.length) this.grow(this.length + 8);
        const o = this.length;
        const D = this.data;
        D[o] = a; D[o + 1] = b; D[o + 2] = c; D[o + 3] = d;
        D[o + 4] = e; D[o + 5] = f; D[o + 6] = g; D[o + 7] = h;
        this.length += 8;
    }

    public pushArray(arr: ArrayLike<number>): void {
        if (this.length + arr.length > this.data.length) this.grow(this.length + arr.length);
        for (let i = 0; i < arr.length; i++) this.data[this.length + i] = arr[i];
        this.length += arr.length;
    }

    public view(): Float32Array {
        return this.data.subarray(0, this.length);
    }

    public get instanceCount(): number {
        return this.length / FLOATS_PER_INSTANCE;
    }

    private grow(min: number): void {
        let cap = this.data.length * 2;
        while (cap < min) cap *= 2;
        const next = new Float32Array(cap);
        next.set(this.data.subarray(0, this.length));
        this.data = next;
    }
}

/** `source` permite re-registrar la textura si el registro la descartó. */
export interface TipBatch { key: string; source: TipSource; instances: FloatList }
export interface InkBatch { key: string; fibers: InkFiber[]; instances: FloatList }
export interface ShapeOp {
    kind: 'polygon' | 'circles';
    data: Float32Array;
    opacity: number;
    bbox: BoundingBox;
}

/** Registro de texturas de punta (implementado por el WebGL2Renderer). */
export interface TipRegistry {
    ensureTip(tip: TipSource): void;
}

export type StrokeBlend = 'over' | 'erase';

export class StrokeGeometry implements StampSink {
    public ellipses = new FloatList();
    public capsules = new FloatList();
    public tips = new Map<string, TipBatch>();
    public inks = new Map<string, InkBatch>();
    public shapes: ShapeOp[] = [];

    public color: [number, number, number] = [0, 0, 0];
    public blend: StrokeBlend = 'over';
    /** Grano de papel (0 = liso) y tamaño de celda en unidades locales. */
    public grain = 0;
    public grainScale = 1.6;

    /** bbox local acumulada de todo lo emitido */
    public bbox: BoundingBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

    /** Se incrementa en cada mutación — el renderer re-sube buffers si cambia. */
    public version = 0;

    /** Recursos GPU asociados (gestionados por WebGL2Renderer). */
    public gpu: unknown = null;
    /** Bytes estimados en GPU (para el presupuesto LRU de GeometryCache). */
    public byteSize = 0;

    private registry: TipRegistry | null;

    constructor(registry: TipRegistry | null) {
        this.registry = registry;
    }

    public isEmpty(): boolean {
        return this.ellipses.length === 0 && this.capsules.length === 0 &&
            this.tips.size === 0 && this.inks.size === 0 && this.shapes.length === 0;
    }

    private grow(x: number, y: number, r: number): void {
        const b = this.bbox;
        if (x - r < b.minX) b.minX = x - r;
        if (y - r < b.minY) b.minY = y - r;
        if (x + r > b.maxX) b.maxX = x + r;
        if (y + r > b.maxY) b.maxY = y + r;
    }

    // ── StampSink ────────────────────────────────────────────────────────

    public ellipse(x: number, y: number, rx: number, ry: number, rotation: number, opacity: number): void {
        this.ellipses.push8(x, y, rx, ry, rotation, opacity, 0, 0);
        this.grow(x, y, Math.max(rx, ry) + 1);
        this.version++;
    }

    public tip(tip: TipSource, x: number, y: number, halfW: number, halfH: number, rotation: number, opacity: number): void {
        let batch = this.tips.get(tip.key);
        if (!batch) {
            this.registry?.ensureTip(tip);
            batch = { key: tip.key, source: { key: tip.key, canvas: tip.canvas }, instances: new FloatList() };
            this.tips.set(tip.key, batch);
        }
        batch.instances.push8(x, y, halfW, halfH, rotation, opacity, 0, 0);
        this.grow(x, y, Math.hypot(halfW, halfH) + 1);
        this.version++;
    }

    public ink(fiberKey: string, fibers: InkFiber[], x: number, y: number, rx: number, ry: number, rotation: number, opacity: number): void {
        let batch = this.inks.get(fiberKey);
        if (!batch) {
            batch = { key: fiberKey, fibers: fibers.map(f => ({ ...f })), instances: new FloatList() };
            this.inks.set(fiberKey, batch);
        }
        batch.instances.push8(x, y, rx, ry, rotation, opacity, 0, 0);
        this.grow(x, y, Math.max(rx, ry) + 1);
        this.version++;
    }

    public capsule(x0: number, y0: number, x1: number, y1: number, halfWidth: number, opacity: number): void {
        this.capsules.push8(x0, y0, x1, y1, halfWidth, opacity, 0, 0);
        this.grow(x0, y0, halfWidth + 1);
        this.grow(x1, y1, halfWidth + 1);
        this.version++;
    }

    public polygon(points: ArrayLike<number>, opacity: number): void {
        if (points.length < 6) return;
        const data = Float32Array.from(points as ArrayLike<number>);
        const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (let i = 0; i < data.length; i += 2) {
            const x = data[i], y = data[i + 1];
            if (x < bbox.minX) bbox.minX = x;
            if (y < bbox.minY) bbox.minY = y;
            if (x > bbox.maxX) bbox.maxX = x;
            if (y > bbox.maxY) bbox.maxY = y;
        }
        this.grow(bbox.minX, bbox.minY, 1);
        this.grow(bbox.maxX, bbox.maxY, 1);
        this.shapes.push({ kind: 'polygon', data, opacity, bbox });
        this.version++;
    }

    public circles(circles: ArrayLike<number>, opacity: number): void {
        if (circles.length < 3) return;
        // Se expande a formato de instancia [x,y,r,r,0,1,0,0]
        const n = Math.floor(circles.length / 3);
        const data = new Float32Array(n * FLOATS_PER_INSTANCE);
        const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (let i = 0; i < n; i++) {
            const x = circles[i * 3], y = circles[i * 3 + 1], r = circles[i * 3 + 2];
            const o = i * FLOATS_PER_INSTANCE;
            data[o] = x; data[o + 1] = y; data[o + 2] = r; data[o + 3] = r;
            data[o + 4] = 0; data[o + 5] = 1;
            if (x - r < bbox.minX) bbox.minX = x - r;
            if (y - r < bbox.minY) bbox.minY = y - r;
            if (x + r > bbox.maxX) bbox.maxX = x + r;
            if (y + r > bbox.maxY) bbox.maxY = y + r;
        }
        this.grow(bbox.minX, bbox.minY, 1);
        this.grow(bbox.maxX, bbox.maxY, 1);
        this.shapes.push({ kind: 'circles', data, opacity, bbox });
        this.version++;
    }

    public clear(): void {
        this.ellipses.length = 0;
        this.capsules.length = 0;
        this.tips.clear();
        this.inks.clear();
        this.shapes = [];
        this.bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        this.version++;
    }

    public instanceCount(): number {
        let n = this.ellipses.instanceCount + this.capsules.instanceCount;
        for (const t of this.tips.values()) n += t.instances.instanceCount;
        for (const k of this.inks.values()) n += k.instances.instanceCount;
        for (const s of this.shapes) n += s.data.length / (s.kind === 'polygon' ? 2 : FLOATS_PER_INSTANCE);
        return n;
    }
}
