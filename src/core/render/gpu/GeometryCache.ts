// src/core/render/gpu/GeometryCache.ts
//
// Caché de geometría GPU por trazo (clave = id del evento, o id@nudge si los
// puntos fueron deformados). La geometría se construye UNA vez reproduciendo el
// trazo con un BrushEngine dedicado (renderers propios → no interfiere con el
// trazo en vivo) y luego se reutiliza en cada frame con la matriz de cámara.
//
// Presupuesto LRU en bytes: los trazos fuera de la escena actual se liberan
// primero cuando se supera el límite.

import { BinarySerializer } from '../../io/BinarySerializer';
import { BrushEngine } from '../BrushEngine';
import { ProfileRegistry } from '../profiles/ProfileRegistry';
import { PencilProfile } from '../profiles/PencilProfiles';
import { parseHexColor } from '../../gl/GLUtils';
import type { SceneItem } from './Scene';
import { StrokeGeometry, type TipRegistry } from './StrokeGeometry';

export interface GeometryDisposer {
    disposeGeometry(geom: StrokeGeometry): void;
}

const DEFAULT_BUDGET_BYTES = 384 * 1024 * 1024;

export class GeometryCache {
    private map = new Map<string, StrokeGeometry>();
    private lastUsed = new Map<string, number>();
    private totalBytes = 0;
    private frame = 0;
    private brush: BrushEngine;
    private registry: TipRegistry;
    private disposer: GeometryDisposer;
    public budgetBytes = DEFAULT_BUDGET_BYTES;

    constructor(registry: TipRegistry, disposer: GeometryDisposer) {
        this.registry = registry;
        this.disposer = disposer;
        this.brush = new BrushEngine(PencilProfile);
    }

    public beginFrame(): void {
        this.frame++;
    }

    public has(key: string): boolean {
        return this.map.has(key);
    }

    /** Devuelve la geometría (construyéndola si hay datos). null = faltan datos en RAM. */
    public get(item: SceneItem): StrokeGeometry | null {
        const cached = this.map.get(item.geometryKey);
        if (cached) {
            this.lastUsed.set(item.geometryKey, this.frame);
            return cached;
        }
        const data = item.dataOverride ?? item.event.data;
        if (!data && !(item.event.decodedPoints && !item.dataOverride)) return null;

        const geom = this.build(item, data);
        this.store(item.geometryKey, geom);
        return geom;
    }

    /** Construye sin cachear (export/timelapse de eventos ad-hoc). */
    public build(item: SceneItem, data: ArrayBuffer | null): StrokeGeometry {
        const ev = item.event;
        let points;
        if (item.dataOverride) {
            points = BinarySerializer.decode(item.dataOverride);
        } else {
            if (!ev.decodedPoints && data) ev.decodedPoints = BinarySerializer.decode(data);
            points = ev.decodedPoints ?? [];
        }

        const profile = ProfileRegistry[ev.profileId] ?? PencilProfile;
        const geom = new StrokeGeometry(this.registry);
        geom.color = parseHexColor(ev.color);
        geom.blend = profile.blendMode === 'destination-out' ? 'erase' : 'over';

        this.brush.reproduceStroke(geom, profile, ev.color, ev.size, ev.opacity, points);
        geom.byteSize = estimateBytes(geom);
        return geom;
    }

    /** Adopta la geometría del trazo en vivo (evita reconstruir al confirmar). */
    public adopt(key: string, geom: StrokeGeometry): void {
        geom.byteSize = estimateBytes(geom);
        this.store(key, geom);
    }

    public missing(items: Iterable<SceneItem>): string[] {
        const out: string[] = [];
        for (const it of items) {
            if (it.kind !== 'stroke') continue;
            if (this.map.has(it.geometryKey)) continue;
            if (it.dataOverride || it.event.data || it.event.decodedPoints) continue;
            out.push(it.id);
        }
        return out;
    }

    public clear(): void {
        for (const g of this.map.values()) this.disposer.disposeGeometry(g);
        this.map.clear();
        this.lastUsed.clear();
        this.totalBytes = 0;
    }

    /** Libera geometría que no pertenece a la escena si se supera el presupuesto. */
    public trim(liveKeys: Set<string>): void {
        if (this.totalBytes <= this.budgetBytes) return;
        const candidates = [...this.map.keys()]
            .filter(k => !liveKeys.has(k))
            .sort((a, b) => (this.lastUsed.get(a) ?? 0) - (this.lastUsed.get(b) ?? 0));
        for (const key of candidates) {
            if (this.totalBytes <= this.budgetBytes * 0.8) break;
            this.evict(key);
        }
    }

    private store(key: string, geom: StrokeGeometry): void {
        const prev = this.map.get(key);
        if (prev && prev !== geom) this.evict(key);
        this.map.set(key, geom);
        this.lastUsed.set(key, this.frame);
        this.totalBytes += geom.byteSize;
    }

    private evict(key: string): void {
        const g = this.map.get(key);
        if (!g) return;
        this.totalBytes -= g.byteSize;
        this.map.delete(key);
        this.lastUsed.delete(key);
        this.disposer.disposeGeometry(g);
    }
}

function estimateBytes(g: StrokeGeometry): number {
    let bytes = (g.ellipses.length + g.capsules.length) * 4;
    for (const t of g.tips.values()) bytes += t.instances.length * 4;
    for (const k of g.inks.values()) bytes += k.instances.length * 4;
    for (const s of g.shapes) bytes += s.data.byteLength;
    return bytes + 256;
}
