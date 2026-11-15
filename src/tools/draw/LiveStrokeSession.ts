// src/tools/draw/LiveStrokeSession.ts
//
// Ciclo de vida compartido de un trazo en vivo (lápiz / borrador raster):
//   pointerdown → HistoryManager.beginStroke + BrushEngine.beginStroke(sink GPU)
//   pointermove → HistoryManager.addPoint     + BrushEngine.drawMove(sink, live)
//   pointerup   → BrushEngine.endStroke → HistoryManager.commitStroke (worker)
//                 → la geometría en vivo se adopta en la caché bajo el id del evento
//
// El muestreo, los estabilizadores y la codificación binaria no cambian.

import type { ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import type { ActionType } from '../../history/TimelineTypes';
import type { StrokeGeometry } from '../../core/render/gpu/StrokeGeometry';
import { ObjectPool } from '../../core/memory/ObjectPool';

export class LiveStrokeSession {
    private ctx: ToolContext;
    private geom: StrokeGeometry | null = null;

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
    }

    public get active(): boolean {
        return this.geom !== null;
    }

    public begin(type: ActionType, toolId: string, data: PointerData): void {
        const { viewport, history, activeBrush, engine } = this.ctx;

        // ThisLayerIsLocked / ThisLayerIsHidden (Concepts): no se pinta a ciegas
        // sobre una capa bloqueada u oculta.
        const layerState = history.getState().layersState.get(engine.activeLayerIndex);
        if (layerState?.locked || layerState?.visible === false) {
            console.info(layerState.locked ? '🔒 Capa bloqueada. Trazo ignorado.' : '🙈 Capa oculta. Trazo ignorado.');
            this.flashBlocked();
            return;
        }

        const canvasPos = viewport.screenToCanvas(data.x, data.y);
        const clean = ObjectPool.getPointerData(canvasPos.x, canvasPos.y, data.pressure, data.pointerType);

        history.beginStroke(type, toolId, clean.x, clean.y, clean.pressure, activeBrush);
        this.geom = engine.beginLiveStroke(
            engine.activeLayerIndex,
            activeBrush.color,
            activeBrush.isErasing() ? 'erase' : 'over',
        );
        activeBrush.beginStroke(this.geom, clean);
        engine.requestRender();
    }

    private flashTimer = 0;
    private flashBlocked(): void {
        const el = this.ctx.engine.container;
        if (!this.flashTimer) {
            const prev = el.style.cursor;
            el.style.cursor = 'not-allowed';
            this.flashTimer = window.setTimeout(() => {
                if (el.style.cursor === 'not-allowed') el.style.cursor = prev;
                this.flashTimer = 0;
            }, 650);
        }
    }

    public move(data: PointerData): void {
        if (!this.geom) return;
        const { viewport, history, activeBrush, engine } = this.ctx;
        const canvasPos = viewport.screenToCanvas(data.x, data.y);
        const clean = ObjectPool.getPointerData(canvasPos.x, canvasPos.y, data.pressure, data.pointerType);
        history.addPoint(clean.x, clean.y, clean.pressure);
        activeBrush.drawMove(this.geom, clean, true);
        engine.requestRender();
    }

    public async end(): Promise<void> {
        const geom = this.geom;
        if (!geom) return;
        this.geom = null;
        const { history, activeBrush, engine, storage, rebuilder } = this.ctx;

        activeBrush.endStroke(geom);
        engine.requestRender();

        const event = await history.commitStroke();
        if (!event) {
            engine.cancelLiveStroke(geom);
            ObjectPool.reset();
            return;
        }

        // La geometría en vivo pasa a la caché bajo el id definitivo (sin re-rasterizar)
        engine.commitLiveStroke(geom, event.id);
        rebuilder.syncSceneNow();

        await storage.saveEvent(event);
        event.isSaved = true;
        history.enforceRamLimit();
        ObjectPool.reset();
    }

    /** Interrupción (cambio de herramienta a mitad de trazo): se confirma lo dibujado. */
    public abort(): void {
        if (this.geom) void this.end();
    }
}
