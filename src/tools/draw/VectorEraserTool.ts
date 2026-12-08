// src/tools/draw/VectorEraserTool.ts
//
// Borrador vectorial: oculta (evento HIDE) los ítems completos que toca.
// V1: consulta la escena GPU (culling por grilla), usa los puntos efectivos
// (NUDGE), borra también imágenes y muestra el radio en el overlay.

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import type { SceneItem } from '../../core/render/gpu/Scene';
import { ToolRegistry } from '../core/ToolRegistry';
import { BinarySerializer } from '../../core/io/BinarySerializer';
import { Mat2DUtils } from '../../core/math/Mat2D';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'SET_TOOL_VECTOR_ERASER': void;
    }
}

const OVERLAY_KEY = 'vector-eraser';
/** Radio en px de pantalla (constante a cualquier zoom). */
const RADIUS_PX = 15;

export class VectorEraserTool implements ITool {
    public readonly id = 'vector-eraser';
    private ctx: ToolContext;
    private erasing = false;
    private cursor: { x: number; y: number } | null = null;
    /** Ids ya enviados a ocultar durante el gesto (evita HIDE duplicados). */
    private pending = new Set<string>();
    private queue: Promise<void> = Promise.resolve();

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        this.ctx.eventBus.on('SET_TOOL_VECTOR_ERASER', () => {
            this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id);
        });
    }

    public isBusy() { return this.erasing; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = 'none';
        this.ctx.engine.setOverlay(OVERLAY_KEY, (g) => this.paintCursor(g));
    }

    public onDeactivate() {
        this.erasing = false;
        this.cursor = null;
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
    }

    public onPointerDown(data: PointerData) {
        this.erasing = true;
        this.pending.clear();
        this.track(data);
        this.performErase(data);
    }

    public onPointerMove(data: PointerData) {
        this.track(data);
        if (!this.erasing) return;
        this.performErase(data);
    }

    public onPointerUp(_data: PointerData) {
        this.erasing = false;
    }

    private track(data: PointerData) {
        this.cursor = { x: data.x, y: data.y };
        this.ctx.engine.requestRender();
    }

    private paintCursor(g: CanvasRenderingContext2D) {
        if (!this.cursor) return;
        g.beginPath();
        g.arc(this.cursor.x, this.cursor.y, RADIUS_PX, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(0,0,0,0.55)';
        g.lineWidth = 1;
        g.stroke();
        g.beginPath();
        g.arc(this.cursor.x, this.cursor.y, RADIUS_PX - 1, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255,255,255,0.8)';
        g.stroke();
    }

    private performErase(data: PointerData) {
        const state = this.ctx.history.getState();
        const layer = state.derivedActiveLayerIndex;
        if (state.layersState.get(layer)?.locked) return;

        const p = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const r = RADIUS_PX / this.ctx.viewport.zoom;
        const region = { minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r };

        const candidates = this.ctx.engine.getScene().queryLayer(layer, region);
        const hits: string[] = [];
        for (const item of candidates) {
            if (this.pending.has(item.id)) continue;
            if (hitItem(item, p.x, p.y, r)) hits.push(item.id);
        }
        if (hits.length === 0) return;
        for (const id of hits) this.pending.add(id);

        // Serializar los commits para mantener el orden en el timeline
        this.queue = this.queue.then(async () => {
            const hideEvent = this.ctx.history.commitHide(hits, this.id);
            this.ctx.rebuilder.syncSceneNow();
            await this.ctx.storage.saveEvent(hideEvent);
            hideEvent.isSaved = true;
        }).catch(console.error);
    }
}

function hitItem(item: SceneItem, px: number, py: number, r: number): boolean {
    // Trabajar en coordenadas locales: el radio se escala por la matriz
    const inv = item.matrix ? Mat2DUtils.invert(item.matrix) : null;
    const local = inv ? Mat2DUtils.apply(inv, px, py) : { x: px, y: py };
    const lr = item.matrix ? r / Mat2DUtils.scaleOf(item.matrix) : r;

    if (item.kind === 'image') {
        const b = item.localBBox;
        return local.x >= b.minX - lr && local.x <= b.maxX + lr && local.y >= b.minY - lr && local.y <= b.maxY + lr;
    }

    const data = item.dataOverride ?? item.event.data;
    if (!data) return false;
    const pts = BinarySerializer.decode(data);
    const rSq = lr * lr;
    if (pts.length === 1) {
        const dx = pts[0].x - local.x, dy = pts[0].y - local.y;
        return dx * dx + dy * dy <= rSq;
    }
    for (let i = 0; i < pts.length - 1; i++) {
        if (distToSegmentSq(local.x, local.y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= rSq) return true;
    }
    return false;
}

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const l2 = (bx - ax) * (bx - ax) + (by - ay) * (by - ay);
    if (l2 === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    let t = ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = ax + t * (bx - ax);
    const projY = ay + t * (by - ay);
    return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

ToolRegistry.register({
    id: 'vector-eraser',
    factory: (ctx) => new VectorEraserTool(ctx),
    downShortcut: 'shift+e',
    isSticky: true
});
