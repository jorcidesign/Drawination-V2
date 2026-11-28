// src/core/render/gpu/Scene.ts
//
// Snapshot inmutable de "qué se dibuja": ítems ordenados cronológicamente,
// capas (orden, opacidad, visibilidad) y color de fondo. Se construye desde un
// TimelineState (o desde un prefijo del spine durante el timelapse).
//
// Inspirado en TreeStrokeSet de Concepts: los ítems se indexan en una grilla
// espacial (SpatialHashGrid) para el viewport culling del lienzo infinito.

import type { BoundingBox } from '../../math/BoundingBox';
import type { TimelineEvent, TimelineState } from '../../../history/TimelineTypes';
import { SpatialHashGrid } from '../../math/SpatialHashGrid';
import type { Mat2D } from '../../math/Mat2D';
import { Mat2DUtils } from '../../math/Mat2D';

export type SceneItemKind = 'stroke' | 'image';

export interface SceneItem {
    readonly id: string;
    readonly kind: SceneItemKind;
    /** Capa destino ya resuelta por layerRoute (merges). */
    readonly layer: number;
    readonly event: TimelineEvent;
    /** Matriz acumulada de TRANSFORM/DUPLICATE (null = identidad). */
    readonly matrix: Mat2D | null;
    /** Datos binarios efectivos (NUDGE puede sustituir los del evento original). */
    readonly dataOverride: ArrayBuffer | null;
    /** Clave de geometría: cambia si cambian los puntos (NUDGE). */
    readonly geometryKey: string;
    /** BBox local (sin matriz) y en mundo (con matriz). */
    readonly localBBox: BoundingBox;
    readonly worldBBox: BoundingBox;
    /** Orden global (para mantener la cronología al filtrar). */
    readonly order: number;
}

export interface SceneLayer {
    readonly index: number;
    readonly visible: boolean;
    readonly opacity: number;
}

export class Scene {
    public readonly items: SceneItem[];
    public readonly itemsByLayer = new Map<number, SceneItem[]>();
    public readonly itemsById = new Map<string, SceneItem>();
    /** Capas creadas, de abajo hacia arriba. */
    public readonly layers: SceneLayer[];
    public readonly background: string;
    public readonly version: number;

    private grid = new SpatialHashGrid(512);
    private static nextVersion = 1;

    constructor(items: SceneItem[], layers: SceneLayer[], background: string) {
        this.items = items;
        this.layers = layers;
        this.background = background;
        this.version = Scene.nextVersion++;

        for (const item of items) {
            this.itemsById.set(item.id, item);
            let list = this.itemsByLayer.get(item.layer);
            if (!list) { list = []; this.itemsByLayer.set(item.layer, list); }
            list.push(item);
            if (Number.isFinite(item.worldBBox.minX)) this.grid.insert(item.id, item.worldBBox);
        }
    }

    public static empty(background = '#FAFAFA'): Scene {
        return new Scene([], [{ index: 0, visible: true, opacity: 1 }], background);
    }

    /** Ítems de una capa que intersectan la región de mundo (en orden cronológico). */
    public queryLayer(layer: number, region: BoundingBox | null): SceneItem[] {
        const list = this.itemsByLayer.get(layer);
        if (!list || list.length === 0) return [];
        if (!region) return list;
        // Para pocas entradas el filtro lineal es más barato que la grilla
        if (list.length < 64) {
            return list.filter(it => intersects(it.worldBBox, region));
        }
        const ids = this.grid.query(region);
        if (ids.size === 0) return [];
        return list.filter(it => ids.has(it.id) && intersects(it.worldBBox, region));
    }

    public worldBounds(): BoundingBox | null {
        let b: BoundingBox | null = null;
        for (const it of this.items) {
            if (!Number.isFinite(it.worldBBox.minX)) continue;
            if (!b) b = { ...it.worldBBox };
            else {
                b.minX = Math.min(b.minX, it.worldBBox.minX);
                b.minY = Math.min(b.minY, it.worldBBox.minY);
                b.maxX = Math.max(b.maxX, it.worldBBox.maxX);
                b.maxY = Math.max(b.maxY, it.worldBBox.maxY);
            }
        }
        return b;
    }
}

function intersects(a: BoundingBox, b: BoundingBox): boolean {
    return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

const INFINITE_BBOX: BoundingBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

/** Construye una Scene a partir del estado derivado del timeline. */
export function buildSceneFromState(state: TimelineState): Scene {
    const items: SceneItem[] = [];
    let order = 0;

    for (const ev of state.active) {
        if (state.hiddenIds.has(ev.id)) continue;

        const isStroke = ev.type === 'STROKE' || ev.type === 'ERASE' || ev.type === 'FILL';
        const isImage = ev.type === 'IMAGE';
        if (!isStroke && !isImage) continue;

        const t = state.transforms.get(ev.id);
        const matrix = t && !(t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1 && t.e === 0 && t.f === 0)
            ? Mat2DUtils.fromDOM(t)
            : null;

        const override = state.dataOverrides.get(ev.id) ?? null;
        const localBBox = override?.bbox ?? ev.bbox ?? (isImage ? imageBBox(ev) : INFINITE_BBOX);
        const worldBBox = Number.isFinite(localBBox.minX)
            ? Mat2DUtils.transformBBox(localBBox, matrix)
            : INFINITE_BBOX;

        items.push({
            id: ev.id,
            kind: isImage ? 'image' : 'stroke',
            layer: state.layerRoute.get(ev.layerIndex) ?? ev.layerIndex,
            event: ev,
            matrix,
            dataOverride: override?.data ?? null,
            geometryKey: override ? `${ev.id}@${override.sourceEventId}` : ev.id,
            localBBox,
            worldBBox,
            order: order++,
        });
    }

    const layers: SceneLayer[] = [];
    for (const idx of state.layerOrder) {
        if (!state.createdLayers.has(idx)) continue;
        const ls = state.layersState.get(idx);
        layers.push({ index: idx, visible: ls?.visible ?? true, opacity: ls?.opacity ?? 1 });
    }

    return new Scene(items, layers, state.backgroundColor);
}

function imageBBox(ev: TimelineEvent): BoundingBox {
    const w = ev.imageWidth ?? 0;
    const h = ev.imageHeight ?? 0;
    return { minX: 0, minY: 0, maxX: w, maxY: h };
}
