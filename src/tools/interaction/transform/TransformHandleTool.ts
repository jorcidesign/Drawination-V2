// src/tools/interaction/transform/TransformHandleTool.ts
//
// MÁQUINA DE ESTADOS PARA UNDO/REDO (Foco -> Viaje -> Salida)
//
// V1 (WebGL2) — inspirado en SelectionTransformEditorImpl de Concepts:
//   • La selección se convierte en "flotante": el motor excluye esos ítems del
//     FBO de su capa, los dibuja en un FBO aparte con la matriz del gesto y
//     atenúa la capa activa al 30 %. No hay sandbox raster: el preview es la
//     misma geometría vectorial re-rasterizada (nítida a cualquier escala).
//   • Los controles se pintan en el overlay 2D en px de pantalla (tamaño
//     constante a cualquier zoom); el hit-test usa los mismos radios / zoom.
//   • Al soltar se confirma un evento TRANSFORM (sin cambios en el historial).

import type { ITool, ToolContext } from '../../core/ITool';
import type { PointerData } from '../../../input/InputManager';
import type { BoundingBox } from '../../../core/math/BoundingBox';
import type { TimelineEvent, ZOrderAction } from '../../../history/TimelineTypes';
import type { IUndoInterceptor, InterceptorResult } from '../../../history/UndoRedoController';
import { ToolRegistry } from '../../core/ToolRegistry';
import { DiagnosticsService } from '../../../history/DiagnosticsService';

import { TransformHandleRenderer } from './TransformHandleRenderer';
import { TransformGestureHandler } from './TransformGestureHandler';
import { TransformContextActions } from './TransformContextActions';

const TransformState = {
    IDLE: 'IDLE',
    FOCUSED: 'FOCUSED',
    DRAGGING: 'DRAGGING',
    SCALING: 'SCALING',
    ROTATING: 'ROTATING',
} as const;
type TransformState = typeof TransformState[keyof typeof TransformState];

const OVERLAY_KEY = 'transform-handle';
const IDENTITY: number[] = [1, 0, 0, 1, 0, 0];

export class TransformHandleTool implements ITool, IUndoInterceptor {
    public readonly id = 'transform-handle';

    private ctx: ToolContext;
    private state: TransformState = TransformState.IDLE;

    private renderer: TransformHandleRenderer;
    private gesture: TransformGestureHandler;
    private actions: TransformContextActions;

    private currentMatrix: number[] = [...IDENTITY];
    private lastAction: 'move' | 'scale' | 'rotate' | 'none' = 'none';
    private isShiftDown = false;
    private _ignoreHistoryRestored = false;

    constructor(ctx: ToolContext) {
        this.ctx = ctx;

        this.renderer = new TransformHandleRenderer();
        this.gesture = new TransformGestureHandler();

        this.actions = new TransformContextActions(ctx);
        this.actions.onSelectionChanged = async () => {
            if (this.state === TransformState.IDLE) return;
            this._showFloating();
        };

        ctx.undoRedoController.registerInterceptor(this);

        // Actualización post-viaje de Undo/Redo
        ctx.eventBus.on('HISTORY_RESTORED', async ({ event }) => {
            if (this._ignoreHistoryRestored) return;
            if (this.state !== TransformState.FOCUSED) return;
            if (event.type !== 'TRANSFORM') return;
            if (!event.targetIds) return;

            const ourIds = this._selectedIdsStr();
            const eventIds = [...event.targetIds].sort().join(',');
            if (ourIds !== eventIds) return;

            const freshBbox = this.ctx.history.getBboxForIds(event.targetIds);
            if (freshBbox) this.ctx.selection.setBbox(freshBbox);

            this.currentMatrix = [...IDENTITY];
            this._showFloating();
        });

        ctx.eventBus.on('SELECTION_DELETE', () => this._handleDelete());
        ctx.eventBus.on('SELECTION_FLIP_H', () => this._handleFlipH());
        ctx.eventBus.on('SELECTION_FLIP_V', () => this._handleFlipV());
        ctx.eventBus.on('SELECTION_DUPLICATE', () => this._handleDuplicate());
        ctx.eventBus.on('SELECTION_ZORDER', (action) => this._handleZOrder(action));
    }

    public isBusy(): boolean {
        return (
            this.state === TransformState.DRAGGING ||
            this.state === TransformState.SCALING ||
            this.state === TransformState.ROTATING
        );
    }

    public async onActivate(): Promise<void> {
        this.ctx.engine.container.style.cursor = 'move';
        window.addEventListener('keydown', this._handleKeyDown);
        window.addEventListener('keyup', this._handleKeyUp);

        if (this.ctx.selection.hasSelection() && this.state !== TransformState.FOCUSED) {
            const ids = Array.from(this.ctx.selection.selectedIds);
            const bbox = this.ctx.selection.bbox;
            this.lastAction = 'none';
            this.currentMatrix = [...IDENTITY];
            if (bbox) await this._enterFocused(ids, bbox);
        }
    }

    public onDeactivate(reason?: string): void {
        window.removeEventListener('keydown', this._handleKeyDown);
        window.removeEventListener('keyup', this._handleKeyUp);

        if (this.state !== TransformState.IDLE || this.ctx.selection.hasSelection()) {
            DiagnosticsService.logTransformState(reason || 'interruption', this.lastAction);
            this._abortAndExit().catch(console.error);
        }
    }

    // ── MÁQUINA DE ESTADOS UNDO/REDO ──────────────────────────────────────

    public async beforeUndo(nextEvent: TimelineEvent | null): Promise<InterceptorResult> {
        if (this.isBusy()) return { handled: true };

        // [FOCO]
        if (this.state === TransformState.IDLE) {
            if (nextEvent?.type === 'TRANSFORM' && nextEvent.targetIds) {
                const bboxPostTransform = this.ctx.history.getBboxForIds(nextEvent.targetIds);
                if (bboxPostTransform) {
                    this.ctx.selection.setSelection(new Set(nextEvent.targetIds), bboxPostTransform);
                    this.lastAction = 'none';
                    this.currentMatrix = [...IDENTITY];
                    this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id);
                    DiagnosticsService.logTransformState('resurrect_undo', 'none');
                }
                return { handled: true }; // Intercepta (no aplica historial aún)
            }
            return { handled: false };
        }

        if (this.state === TransformState.FOCUSED) {
            // [VIAJE]
            if (
                nextEvent?.type === 'TRANSFORM' &&
                nextEvent.targetIds &&
                this._selectedIdsStr() === [...nextEvent.targetIds].sort().join(',')
            ) {
                DiagnosticsService.logTransformState('travel_undo', this.lastAction);
                return { handled: false }; // Deja que el historial actúe
            }

            // [SALIDA]
            DiagnosticsService.logTransformState('undo_exit', this.lastAction);
            await this._exitToLasso();
            return { handled: true }; // Intercepta actuando como Escape
        }

        return { handled: false };
    }

    public async beforeRedo(nextEvent: TimelineEvent | null): Promise<InterceptorResult> {
        if (this.isBusy()) return { handled: true };

        // [FOCO]
        if (this.state === TransformState.IDLE) {
            if (nextEvent?.type === 'TRANSFORM' && nextEvent.targetIds) {
                // Al rehacer, el evento aún no se aplica: bbox en la posición A.
                const bboxPreTransform = this.ctx.history.getBboxForIds(nextEvent.targetIds);
                if (bboxPreTransform) {
                    this.ctx.selection.setSelection(new Set(nextEvent.targetIds), bboxPreTransform);
                    this.lastAction = 'none';
                    this.currentMatrix = [...IDENTITY];
                    this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id);
                    DiagnosticsService.logTransformState('resurrect_redo', 'none');
                }
                return { handled: true };
            }
            return { handled: false };
        }

        if (this.state === TransformState.FOCUSED) {
            // [VIAJE]
            if (
                nextEvent?.type === 'TRANSFORM' &&
                nextEvent.targetIds &&
                this._selectedIdsStr() === [...nextEvent.targetIds].sort().join(',')
            ) {
                DiagnosticsService.logTransformState('travel_redo', this.lastAction);
                return { handled: false };
            }

            // [SALIDA]
            DiagnosticsService.logTransformState('redo_exit', this.lastAction);
            await this._exitToLasso();
            return { handled: true };
        }

        return { handled: false };
    }

    // ── Pointer events ────────────────────────────────────────────────────

    public onPointerDown(data: PointerData): void {
        if (this.state !== TransformState.FOCUSED) return;

        const canvasPos = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const bbox = this.ctx.selection.bbox;
        if (!bbox) return;

        const hit = this.gesture.hitTest(canvasPos.x, canvasPos.y, bbox, this.ctx.viewport.zoom);

        if (hit.kind === 'scale') {
            this.state = TransformState.SCALING;
            this.gesture.beginScale(hit);
            this.ctx.engine.container.style.cursor = 'nwse-resize';
        } else if (hit.kind === 'rotate') {
            this.state = TransformState.ROTATING;
            this.gesture.beginRotate(hit, canvasPos.x, canvasPos.y);
            this.ctx.engine.container.style.cursor = 'alias';
        } else if (hit.kind === 'drag') {
            this.state = TransformState.DRAGGING;
            this.gesture.beginDrag(canvasPos.x, canvasPos.y);
            this.ctx.engine.container.style.cursor = 'move';
        } else {
            DiagnosticsService.logTransformState('click_outside', this.lastAction);
            void this._exitToLasso();
        }
    }

    public onPointerMove(data: PointerData): void {
        if (this.state === TransformState.IDLE || this.state === TransformState.FOCUSED) return;

        const canvasPos = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const matrix = this.gesture.computeMatrix(canvasPos.x, canvasPos.y, this.isShiftDown);
        if (matrix) {
            this.currentMatrix = matrix;
            this._updatePreview();
        }
    }

    public async onPointerUp(_data: PointerData): Promise<void> {
        if (this.state === TransformState.IDLE || this.state === TransformState.FOCUSED) return;

        const gestureType = this.gesture.getGestureType();
        this.gesture.clear();
        this.state = TransformState.FOCUSED;
        this.ctx.engine.container.style.cursor = 'move';

        if (this.currentMatrix.join(',') === IDENTITY.join(',')) return;

        this.lastAction = gestureType === 'scale' ? 'scale' : gestureType === 'rotate' ? 'rotate' : 'move';
        const targetIds = Array.from(this.ctx.selection.selectedIds);
        const matrix = this.currentMatrix;

        this._ignoreHistoryRestored = true;
        try {
            const event = await this.ctx.history.commitTransform(targetIds, matrix);

            // La escena incorpora la nueva matriz y la flotante vuelve a identidad
            // en el mismo frame: no hay salto visual.
            this.currentMatrix = [...IDENTITY];
            const freshBbox = this.ctx.history.getBboxForIds(targetIds);
            if (freshBbox) this.ctx.selection.setBbox(freshBbox);
            this.ctx.rebuilder.syncSceneNow();
            this.ctx.engine.setFloatingMatrix(IDENTITY);

            await this.ctx.storage.saveEvent(event);
            event.isSaved = true;
            this.ctx.history.enforceRamLimit();
        } finally {
            this._ignoreHistoryRestored = false;
        }
    }

    private async _handleDelete(): Promise<void> {
        if (this.state !== TransformState.FOCUSED || !this.ctx.selection.hasSelection()) return;
        const deleted = await this.actions.delete();
        if (!deleted) return;
        await this._exitToLasso();
        await this.ctx.rebuilder.rebuild();
    }

    private async _handleFlipH(): Promise<void> {
        if (this.state !== TransformState.FOCUSED || !this.ctx.selection.hasSelection()) return;
        await this.actions.flipH();
    }

    private async _handleFlipV(): Promise<void> {
        if (this.state !== TransformState.FOCUSED || !this.ctx.selection.hasSelection()) return;
        await this.actions.flipV();
    }

    private async _handleZOrder(action: ZOrderAction): Promise<void> {
        if (this.state !== TransformState.FOCUSED || !this.ctx.selection.hasSelection()) return;
        this._ignoreHistoryRestored = true;
        try {
            await this.actions.zOrder(action);
        } finally {
            this._ignoreHistoryRestored = false;
        }
        this._showFloating();
    }

    private async _handleDuplicate(): Promise<void> {
        if (this.state !== TransformState.FOCUSED || !this.ctx.selection.hasSelection()) return;

        const newIds = await this.actions.duplicate();
        if (newIds.length === 0) return;

        this._ignoreHistoryRestored = true;
        await this.ctx.rebuilder.rebuild();
        this._ignoreHistoryRestored = false;

        const newBbox = this.ctx.history.getBboxForIds(newIds);
        if (newBbox) await this._enterFocused(newIds, newBbox);
    }

    private async _enterFocused(ids: string[], bbox: BoundingBox): Promise<void> {
        this.state = TransformState.FOCUSED;
        this.ctx.selection.setSelection(new Set(ids), bbox);
        this.currentMatrix = [...IDENTITY];
        this.lastAction = 'none';

        // Garantiza que la escena del motor incluye los ítems seleccionados
        this.ctx.rebuilder.syncSceneNow();
        if (this.state !== TransformState.FOCUSED) return;

        this._showFloating();
        this.ctx.engine.container.style.cursor = 'move';
    }

    private async _abortAndExit(): Promise<void> {
        if (this.state === TransformState.IDLE && !this.ctx.selection.hasSelection()) return;

        this._clearVisuals();
        this.state = TransformState.IDLE;
        this.gesture.clear();
        this.ctx.selection.clear();
        this.currentMatrix = [...IDENTITY];
    }

    private async _exitToLasso(): Promise<void> {
        await this._abortAndExit();
        this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', 'lasso');
    }

    // ── Visuales ──────────────────────────────────────────────────────────

    /** Activa la selección flotante (y la atenuación de la capa) + controles. */
    private _showFloating(): void {
        const { engine } = this.ctx;
        engine.setFloatingSelection(this.ctx.selection.selectedIds, engine.activeLayerIndex);
        engine.setFloatingMatrix(this.currentMatrix);
        engine.setOverlay(OVERLAY_KEY, (g) => this._paintHandles(g));
    }

    private _updatePreview(): void {
        this.ctx.engine.setFloatingMatrix(this.currentMatrix);
    }

    private _clearVisuals(): void {
        this.ctx.engine.setFloatingSelection(null);
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
    }

    private _paintHandles(g: CanvasRenderingContext2D): void {
        if (this.state === TransformState.IDLE) return;
        const vp = this.ctx.viewport;
        const container = this.ctx.engine.container;
        this.renderer.drawHandle(
            g,
            this.currentMatrix,
            this.ctx.selection.bbox,
            (x, y) => vp.canvasToScreen(x, y),
            container.clientWidth || window.innerWidth,
            container.clientHeight || window.innerHeight,
        );
    }

    private _selectedIdsStr(): string {
        return Array.from(this.ctx.selection.selectedIds).sort().join(',');
    }

    private _handleKeyDown = async (e: KeyboardEvent): Promise<void> => {
        if (e.key === 'Shift') {
            this.isShiftDown = true;
            if (this.state === TransformState.SCALING || this.state === TransformState.ROTATING) {
                this._updatePreview();
            }
        }

        if (this.state === TransformState.IDLE) return;

        if (e.key === 'Enter') {
            e.preventDefault(); e.stopPropagation();
            DiagnosticsService.logTransformState('enter', this.lastAction);
            await this._exitToLasso();
        } else if (e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation();
            DiagnosticsService.logTransformState('escape', this.lastAction);
            await this._exitToLasso();
        }

        // Organizar: Ctrl+] adelantar · Ctrl+Shift+] al frente
        //            Ctrl+[ atrasar   · Ctrl+Shift+[ al fondo
        if ((e.ctrlKey || e.metaKey) && (e.code === 'BracketRight' || e.code === 'BracketLeft')) {
            e.preventDefault(); e.stopPropagation();
            const up = e.code === 'BracketRight';
            const action: ZOrderAction = e.shiftKey ? (up ? 'front' : 'back') : (up ? 'forward' : 'backward');
            await this._handleZOrder(action);
            return;
        }

        if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            await this._handleDelete();
        }
    };

    private _handleKeyUp = (e: KeyboardEvent): void => {
        if (e.key === 'Shift') {
            this.isShiftDown = false;
            if (this.state === TransformState.SCALING || this.state === TransformState.ROTATING) {
                this._updatePreview();
            }
        }
    };
}

ToolRegistry.register({
    id: 'transform-handle',
    factory: (ctx) => new TransformHandleTool(ctx),
});
