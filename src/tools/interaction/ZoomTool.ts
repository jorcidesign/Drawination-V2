// src/tools/interaction/ZoomTool.ts
import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import { ToolRegistry } from '../core/ToolRegistry';
import { Cursors } from '../../ui/Cursors';

export class ZoomTool implements ITool {
    public readonly id = 'zoom';
    private ctx: ToolContext;
    private zooming: boolean = false;
    private lastX: number = 0;
    private anchorX: number = 0;
    private anchorY: number = 0;

    constructor(ctx: ToolContext) { this.ctx = ctx; }

    public isBusy() { return this.zooming; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = Cursors.zoomIn;
    }

    public onDeactivate() {
        this.zooming = false;
    }

    public onPointerDown(data: PointerData) {
        this.zooming = true;
        this.lastX = data.x;
        this.anchorX = data.x;
        this.anchorY = data.y;
        this.ctx.engine.container.style.cursor = Cursors.zoomIn;
    }

    public onPointerMove(data: PointerData) {
        if (!this.zooming) return;
        const dx = data.x - this.lastX;
        // Cursor según la dirección del arrastre: derecha acerca, izquierda aleja
        if (dx !== 0) this.ctx.engine.container.style.cursor = dx > 0 ? Cursors.zoomIn : Cursors.zoomOut;
        const scaleFactor = Math.exp(dx * 0.005);
        this.ctx.viewport.zoomBy(scaleFactor, this.anchorX, this.anchorY);
        this.lastX = data.x;
    }

    public onPointerUp(_data: PointerData) {
        this.zooming = false;
        this.ctx.engine.container.style.cursor = Cursors.zoomIn;
    }
}

ToolRegistry.register({ id: 'zoom', factory: (ctx) => new ZoomTool(ctx), downShortcut: 'z', upShortcut: 'z', isSticky: false });