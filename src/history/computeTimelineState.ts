// src/history/computeTimelineState.ts
import type { TimelineEvent, TimelineState, LayerState, DataOverride, ZOrderAction } from './TimelineTypes';
import { isTransformEvent, isHideEvent, isDuplicateGroupEvent, isNudgeEvent, isZOrderEvent } from './TimelineTypes';

const MAX_LAYERS = 10;
export const DEFAULT_BACKGROUND_COLOR = '#FAFAFA';

function buildDefaultLayerState(index: number): LayerState {
    return {
        visible: true,
        opacity: 1.0,
        locked: false,
        name: `Capa ${index + 1}`,
    };
}

export function computeTimelineState(timeline: TimelineEvent[]): TimelineState {
    const spine: TimelineEvent[] = [];
    const undone: TimelineEvent[] = [];

    for (const event of timeline) {
        if (event.type === 'UNDO') {
            if (spine.length > 0) undone.push(spine.pop()!);
        } else if (event.type === 'REDO') {
            if (undone.length > 0) spine.push(undone.pop()!);
        } else {
            spine.push(event);
            undone.length = 0;
        }
    }

    const active: TimelineEvent[] = [];
    const transforms = new Map<string, DOMMatrix>();
    const hiddenIds = new Set<string>();
    const layersState = new Map<number, LayerState>();
    const layerRoute = new Map<number, number>();
    const dataOverrides = new Map<string, DataOverride>();

    const createdLayers = new Set<number>([0]);
    let layerOrder = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    let derivedActiveLayerIndex = 0;
    let backgroundColor = DEFAULT_BACKGROUND_COLOR;

    for (let i = 0; i < MAX_LAYERS; i++) {
        layersState.set(i, buildDefaultLayerState(i));
        layerRoute.set(i, i);
    }

    for (const ev of spine) {
        switch (ev.type) {
            case 'STROKE': case 'ERASE': case 'FILL':
                active.push(ev); break;

            case 'IMAGE':
                active.push(ev); break;

            case 'NUDGE':
                if (isNudgeEvent(ev)) {
                    for (const p of ev.nudgePayloads) {
                        dataOverrides.set(p.id, { data: p.data, bbox: p.bbox, sourceEventId: ev.id });
                    }
                }
                break;

            case 'ZORDER':
                if (isZOrderEvent(ev)) applyZOrder(active, new Set(ev.targetIds), ev.zOrderAction, layerRoute);
                break;

            // ── DUPLICATE_GROUP atómico ───────────────────────────────────
            // Genera eventos sintéticos en active[] para que el rebuild los dibuje.
            //
            // CONTRATO DE BBOX:
            //   payload.bbox = bbox ORIGINAL sin proyectar (igual que ev.bbox en STROKE).
            //   payload.matrix se almacena en `transforms` para que:
            //     1. getActiveCommands() lo inyecte en StrokeCommand.transform
            //        → execute() aplica ctx.transform(matrix) → dibuja en posición correcta.
            //     2. getBboxForIds() lo aplique sobre payload.bbox (original)
            //        → calcula el bbox del clon en posición real, sin doble proyección.
            //
            //   Este pipeline es idéntico al de un STROKE seguido de un TRANSFORM.
            case 'DUPLICATE_GROUP': {
                if (isDuplicateGroupEvent(ev)) {
                    for (const payload of ev.clonePayloads) {
                        // Evento sintético con el bbox original (sin proyectar).
                        // getBboxForIds() aplicará payload.matrix sobre él.
                        const syntheticEvent: TimelineEvent = {
                            id: payload.id,
                            type: 'STROKE',
                            toolId: 'duplicate',
                            profileId: payload.profileId,
                            layerIndex: ev.layerIndex,
                            timestamp: ev.timestamp,
                            color: payload.color,
                            size: payload.size,
                            opacity: payload.opacity,
                            data: payload.data,
                            bbox: payload.bbox, // bbox original, sin proyectar
                            isSaved: true,
                        };
                        active.push(syntheticEvent);

                        // Almacenar la matriz en transforms para:
                        // a) que getActiveCommands() la inyecte en StrokeCommand → renderizado correcto
                        // b) que getBboxForIds() la aplique sobre bbox original → handle correctamente enmarcado
                        if (payload.matrix) {
                            transforms.set(payload.id, new DOMMatrix(payload.matrix));
                        }
                    }
                }
                break;
            }

            case 'TRANSFORM':
                if (isTransformEvent(ev)) {
                    const newMatrix = new DOMMatrix(ev.transformMatrix);
                    for (const id of ev.targetIds) {
                        const current = transforms.get(id) ?? new DOMMatrix();
                        transforms.set(id, newMatrix.multiply(current));
                    }
                }
                break;

            case 'HIDE':
                if (isHideEvent(ev)) { for (const id of ev.targetIds) hiddenIds.add(id); }
                break;

            case 'BACKGROUND_COLOR':
                if (ev.backgroundColor) backgroundColor = ev.backgroundColor;
                break;

            case 'LAYER_SELECT':
                derivedActiveLayerIndex = ev.layerIndex;
                break;

            case 'LAYER_CREATE': {
                const existing = layersState.get(ev.layerIndex) ?? buildDefaultLayerState(ev.layerIndex);
                layersState.set(ev.layerIndex, {
                    ...existing,
                    name: ev.layerName ?? `Capa ${ev.layerIndex + 1}`,
                    visible: true,
                    locked: ev.locked ?? false,
                    opacity: ev.layerOpacity ?? 1.0
                });
                createdLayers.add(ev.layerIndex);
                derivedActiveLayerIndex = ev.layerIndex;
                break;
            }

            case 'LAYER_DELETE': {
                createdLayers.delete(ev.layerIndex);
                if (derivedActiveLayerIndex === ev.layerIndex) {
                    let newActive = 0;
                    for (let i = ev.layerIndex - 1; i >= 0; i--) {
                        if (createdLayers.has(i)) { newActive = i; break; }
                    }
                    derivedActiveLayerIndex = newActive;
                }
                break;
            }

            case 'LAYER_VISIBILITY': {
                const layer = layersState.get(ev.layerIndex) ?? buildDefaultLayerState(ev.layerIndex);
                layersState.set(ev.layerIndex, { ...layer, visible: ev.visible ?? layer.visible });
                break;
            }

            case 'LAYER_OPACITY': {
                const layer = layersState.get(ev.layerIndex) ?? buildDefaultLayerState(ev.layerIndex);
                layersState.set(ev.layerIndex, { ...layer, opacity: ev.layerOpacity ?? layer.opacity });
                break;
            }

            case 'LAYER_LOCK': {
                const layer = layersState.get(ev.layerIndex) ?? buildDefaultLayerState(ev.layerIndex);
                layersState.set(ev.layerIndex, { ...layer, locked: ev.locked ?? layer.locked });
                break;
            }

            case 'LAYER_REORDER': {
                if (ev.layerOrder) {
                    const uncreated = layerOrder.filter(id => !createdLayers.has(id));
                    layerOrder = [...uncreated, ...ev.layerOrder];
                }
                break;
            }

            case 'LAYER_MERGE_DOWN': {
                const source = ev.layerIndex;
                const currentIndexInOrder = layerOrder.indexOf(source);
                let target = -1;
                for (let i = currentIndexInOrder - 1; i >= 0; i--) {
                    if (createdLayers.has(layerOrder[i])) { target = layerOrder[i]; break; }
                }

                if (target >= 0) {
                    const finalDest = layerRoute.get(target) ?? target;
                    for (const [key, value] of layerRoute.entries()) {
                        if (value === source) layerRoute.set(key, finalDest);
                    }
                    layerRoute.set(source, finalDest);
                    const layer = layersState.get(source) ?? buildDefaultLayerState(source);
                    layersState.set(source, { ...layer, visible: false });
                    createdLayers.delete(source);

                    if (derivedActiveLayerIndex === source) derivedActiveLayerIndex = finalDest;
                }
                break;
            }

            case 'UNDO':
            case 'REDO':
            case 'FLIP_H':
                break;
        }
    }

    return {
        spine, active, transforms, hiddenIds,
        layersState, layerRoute, derivedActiveLayerIndex,
        undone, backgroundColor, createdLayers, layerOrder, dataOverrides
    };
}
/**
 * Reordena in-place los ítems seleccionados dentro de cada capa efectiva.
 * Las posiciones de `active` que pertenecen a otras capas no se tocan.
 *
 *  front/back      → la selección (orden relativo intacto) pasa a la cima/base.
 *  forward/backward → la selección sube/baja UN nivel: se coloca justo encima
 *                    (debajo) del primer ítem no seleccionado por encima del
 *                    más alto (por debajo del más bajo). Los ERASE no cuentan
 *                    como nivel: son parte del ráster de la capa, no objetos.
 */
export function applyZOrder(active: TimelineEvent[], ids: Set<string>, action: ZOrderAction, layerRoute: Map<number, number>): void {
    const layerOf = (ev: TimelineEvent) => layerRoute.get(ev.layerIndex) ?? ev.layerIndex;
    const layers = new Set<number>();
    for (const ev of active) if (ids.has(ev.id)) layers.add(layerOf(ev));

    for (const layer of layers) {
        const slots: number[] = [];
        for (let i = 0; i < active.length; i++) if (layerOf(active[i]) === layer) slots.push(i);
        const seq = slots.map(i => active[i]);
        const sel = seq.filter(e => ids.has(e.id));
        const rest = seq.filter(e => !ids.has(e.id));
        if (sel.length === 0 || rest.length === 0) continue;

        let insertAt: number; // índice en `rest` donde se inserta el bloque
        if (action === 'front') insertAt = rest.length;
        else if (action === 'back') insertAt = 0;
        else if (action === 'forward') {
            let top = -1;
            for (let i = seq.length - 1; i >= 0; i--) if (ids.has(seq[i].id)) { top = i; break; }
            const above = seq.slice(top + 1).find(e => e.type !== 'ERASE');
            if (!above) insertAt = rest.length;
            else insertAt = rest.indexOf(above) + 1;
        } else {
            const bottom = seq.findIndex(e => ids.has(e.id));
            let below: TimelineEvent | undefined;
            for (let i = bottom - 1; i >= 0; i--) if (seq[i].type !== 'ERASE') { below = seq[i]; break; }
            insertAt = below ? rest.indexOf(below) : 0;
        }

        const next = [...rest.slice(0, insertAt), ...sel, ...rest.slice(insertAt)];
        for (let k = 0; k < slots.length; k++) active[slots[k]] = next[k];
    }
}
