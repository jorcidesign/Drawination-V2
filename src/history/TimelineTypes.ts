// src/history/TimelineTypes.ts
import type { BoundingBox } from '../core/math/BoundingBox';
import type { StrokePoint } from '../core/io/BinarySerializer';

export type DrawingAction = 'STROKE' | 'ERASE' | 'FILL';
export type TransformAction = 'TRANSFORM' | 'HIDE' | 'DUPLICATE_GROUP';
export type LayerAction = 'LAYER_CREATE' | 'LAYER_DELETE' | 'LAYER_REORDER' | 'LAYER_OPACITY' | 'LAYER_VISIBILITY' | 'LAYER_LOCK' | 'LAYER_MERGE_DOWN' | 'LAYER_SELECT' | 'LAYER_DUPLICATE' | 'BACKGROUND_COLOR';
export type ControlAction = 'UNDO' | 'REDO' | 'FLIP_H';
// V1: contenido no-trazo (moodboard) y deformación vectorial (Empuje/Nudge)
export type ContentAction = 'IMAGE' | 'NUDGE' | 'ZORDER';

/** Orden de apilado dentro de la capa (Organizar en Concepts). */
export type ZOrderAction = 'front' | 'forward' | 'backward' | 'back';
export type ActionType = DrawingAction | TransformAction | LayerAction | ControlAction | ContentAction;

// ── Payload atómico para DUPLICATE_GROUP ─────────────────────────────────────
// Cada entrada describe un clon: sus datos binarios y la matriz heredada del original.
// Esto permite que DuplicateGroupCommand reproduzca todos los clones en un solo
// execute(), haciendo que Ctrl+Z deshaga TODO el duplicado en un paso.
export interface ClonePayload {
    /** ID del clon — coincide con las entradas de TimelineEvent.newIds */
    id: string;
    /** ID del trazo original del que proviene */
    sourceId: string;
    profileId: string;
    color: string;
    size: number;
    opacity: number;
    /** Datos binarios del trazo (ya descomprimidos) */
    data: ArrayBuffer;
    /** Matriz afín [a,b,c,d,tx,ty] del clon = offsetMatrix × matrizOriginal */
    matrix?: number[];
    bbox?: BoundingBox;
}

// ── Payload de NUDGE ─────────────────────────────────────────────────────────
// Un evento NUDGE sustituye los puntos de N trazos (en su espacio LOCAL, antes de
// la matriz de TRANSFORM). Los datos originales del trazo nunca se mutan: el
// undo/redo de NUDGE es puramente declarativo vía computeTimelineState.
export interface NudgePayload {
    /** ID del trazo deformado */
    id: string;
    /** Puntos deformados codificados con BinarySerializer (sin comprimir) */
    data: ArrayBuffer;
    /** BBox local de los puntos deformados */
    bbox: BoundingBox;
}

export interface DataOverride {
    data: ArrayBuffer;
    bbox: BoundingBox;
    /** Evento NUDGE que produjo la versión vigente de los puntos */
    sourceEventId: string;
}

export interface TimelineEvent {
    readonly id: string;
    readonly type: ActionType;
    readonly toolId: string;
    readonly profileId: string;
    readonly layerIndex: number;
    readonly timestamp: number;

    readonly color: string;
    readonly size: number;
    readonly opacity: number;

    data: ArrayBuffer | null;
    compressedData?: ArrayBuffer;
    isCompressed?: boolean;
    isSaved?: boolean;
    readonly bbox?: BoundingBox;

    readonly targetIds?: string[];
    readonly transformMatrix?: number[];

    readonly sourceIds?: string[];
    readonly newIds?: string[];

    // ── DUPLICATE_GROUP atómico ───────────────────────────────────────────
    // Contiene los datos de TODOS los clones incrustados.
    // Cuando este campo está presente, DuplicateGroupCommand lo usa para
    // reproducir todos los trazos sin necesidad de eventos separados en el timeline.
    clonePayloads?: ClonePayload[];

    readonly layerName?: string;
    readonly fromIndex?: number;
    readonly toIndex?: number;
    readonly layerOpacity?: number;
    readonly visible?: boolean;
    readonly locked?: boolean;

    readonly backgroundColor?: string;
    readonly layerOrder?: number[];

    // ── IMAGE (moodboard) ─────────────────────────────────────────────────
    // La imagen se persiste como Blob dentro del propio evento (IndexedDB
    // soporta Blobs vía structured clone). bbox = rectángulo en mundo al importar.
    readonly imageBlob?: Blob;
    readonly imageWidth?: number;
    readonly imageHeight?: number;
    readonly imageName?: string;

    // ── NUDGE ─────────────────────────────────────────────────────────────
    nudgePayloads?: NudgePayload[];

    // ── ZORDER ────────────────────────────────────────────────────────────
    // Reordena targetIds dentro de su capa. Declarativo: computeTimelineState
    // reordena `active`, así Undo/Redo y Timelapse lo respetan sin más.
    readonly zOrderAction?: ZOrderAction;

    undoCount?: number;

    groupId?: string;

    // 🚀 BATALLA 1 (MEMOIZACIÓN): Caché de los puntos matemáticos ya decodificados
    decodedPoints?: StrokePoint[];
}

export interface LayerState {
    visible: boolean;
    opacity: number;
    locked: boolean;
    name: string;
}

export interface TimelineState {
    readonly active: TimelineEvent[];
    readonly transforms: Map<string, DOMMatrix>;
    readonly hiddenIds: Set<string>;
    readonly layersState: Map<number, LayerState>;
    readonly layerRoute: Map<number, number>;
    readonly derivedActiveLayerIndex: number;
    readonly spine: TimelineEvent[];
    readonly undone: TimelineEvent[];
    readonly backgroundColor: string;
    readonly createdLayers: Set<number>;
    readonly layerOrder: number[];
    /** Puntos vigentes de trazos deformados por NUDGE (id → datos) */
    readonly dataOverrides: Map<string, DataOverride>;
}

export function isDrawingEvent(ev: TimelineEvent): ev is TimelineEvent & { data: ArrayBuffer | null; bbox: BoundingBox } {
    return ev.type === 'STROKE' || ev.type === 'ERASE' || ev.type === 'FILL';
}
export function isTransformEvent(ev: TimelineEvent): ev is TimelineEvent & { targetIds: string[]; transformMatrix: number[] } {
    return ev.type === 'TRANSFORM' && ev.targetIds != null && ev.transformMatrix != null;
}
export function isHideEvent(ev: TimelineEvent): ev is TimelineEvent & { targetIds: string[] } {
    return ev.type === 'HIDE' && ev.targetIds != null;
}
export function isDuplicateGroupEvent(ev: TimelineEvent): ev is TimelineEvent & { newIds: string[]; clonePayloads: ClonePayload[] } {
    return ev.type === 'DUPLICATE_GROUP' && ev.newIds != null && ev.clonePayloads != null;
}
export function isImageEvent(ev: TimelineEvent): boolean {
    return ev.type === 'IMAGE';
}
export function isZOrderEvent(ev: TimelineEvent): ev is TimelineEvent & { targetIds: string[]; zOrderAction: ZOrderAction } {
    return ev.type === 'ZORDER' && ev.targetIds != null && ev.zOrderAction != null;
}
export function isNudgeEvent(ev: TimelineEvent): ev is TimelineEvent & { nudgePayloads: NudgePayload[] } {
    return ev.type === 'NUDGE' && ev.nudgePayloads != null;
}
/** Ítems seleccionables/transformables en el lienzo (trazos e imágenes). */
export function isCanvasItemEvent(ev: TimelineEvent): boolean {
    return ev.type === 'STROKE' || ev.type === 'ERASE' || ev.type === 'FILL' || ev.type === 'IMAGE';
}
export function isLayerEvent(ev: TimelineEvent): boolean {
    return ev.type === 'LAYER_CREATE' || ev.type === 'LAYER_DELETE' ||
        ev.type === 'LAYER_REORDER' || ev.type === 'LAYER_OPACITY' ||
        ev.type === 'LAYER_VISIBILITY' || ev.type === 'LAYER_LOCK' ||
        ev.type === 'LAYER_MERGE_DOWN';
}
export function isControlEvent(ev: TimelineEvent): boolean {
    return ev.type === 'UNDO' || ev.type === 'REDO' || ev.type === 'FLIP_H';
}