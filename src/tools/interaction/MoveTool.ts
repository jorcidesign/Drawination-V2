// src/tools/interaction/MoveTool.ts
//
// Mueve TODO el contenido de la capa activa.
//
// V1 (WebGL2): el movimiento es un evento TRANSFORM sobre todos los ítems de la
// capa (trazos, borrados e imágenes). Como los ERASE de la capa reciben la misma
// matriz que los STROKE que borran, la relación espacial se conserva: el
// problema de la versión Canvas2D ("el borrado se descose") desaparece porque
// el borrado ya no es una máscara global sino geometría dentro del mismo FBO.
//
// Preview: selección flotante del motor (FBO aparte con la matriz del gesto).

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import { ToolRegistry } from '../core/ToolRegistry';

export class MoveTool implements ITool {
    public readonly id = 'move';
    private ctx: ToolContext;
    private moving = false;
    private startWorld = { x: 0, y: 0 };
    private ids: string[] = [];
    private matrix: number[] = [1, 0, 0, 1, 0, 0];

    constructor(ctx: ToolContext) { this.ctx = ctx; }

    public isBusy() { return this.moving; }
    public onActivate() { this.ctx.engine.container.style.cursor = 'move'; }

    public onDeactivate() {
        if (this.moving) void this.finish();
    }

    public onPointerDown(data: PointerData) {
        const state = this.ctx.history.getState();
        const layer = state.derivedActiveLayerIndex;
        if (state.layersState.get(layer)?.locked) {
            console.info('🔒 Capa bloqueada. Movimiento ignorado.');
            return;
        }

        const items = this.ctx.engine.getScene().itemsByLayer.get(layer) ?? [];
        if (items.length === 0) return;

        this.ids = items.map(it => it.id);
        this.moving = true;
        this.matrix = [1, 0, 0, 1, 0, 0];
        this.startWorld = this.ctx.viewport.screenToCanvas(data.x, data.y);
        // Sin atenuación: la capa queda vacía mientras todo su contenido flota
        this.ctx.engine.setFloatingSelection(new Set(this.ids), null);
    }

    public onPointerMove(data: PointerData) {
        if (!this.moving) return;
        const p = this.ctx.viewport.screenToCanvas(data.x, data.y);
        this.matrix = [1, 0, 0, 1, p.x - this.startWorld.x, p.y - this.startWorld.y];
        this.ctx.engine.setFloatingMatrix(this.matrix);
    }

    public async onPointerUp(_data: PointerData) {
        if (!this.moving) return;
        await this.finish();
    }

    private async finish(): Promise<void> {
        this.moving = false;
        const [, , , , dx, dy] = this.matrix;
        const ids = this.ids;
        this.ids = [];

        if (Math.abs(dx) <= 0.01 && Math.abs(dy) <= 0.01) {
            this.ctx.engine.setFloatingSelection(null);
            return;
        }

        const event = await this.ctx.history.commitTransform(ids, this.matrix);
        // Escena con la nueva matriz + fin de la flotante en el mismo frame
        this.ctx.rebuilder.syncSceneNow();
        this.ctx.engine.setFloatingSelection(null);

        await this.ctx.storage.saveEvent(event);
        event.isSaved = true;
        this.ctx.history.enforceRamLimit();
    }
}

ToolRegistry.register({ id: 'move', factory: (ctx) => new MoveTool(ctx), downShortcut: 'v', isSticky: true });
