// src/tools/draw/EraserTool.ts
//
// Borrador raster: mismo pipeline que el lápiz, con blending destination-out
// (premultiplicado: dst × (1 − srcα)) sobre el FBO de la capa activa.

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import { ToolRegistry } from '../core/ToolRegistry';
import { HardEraserProfile } from '../../core/render/profiles/HardEraserProfile';
import { LiveStrokeSession } from './LiveStrokeSession';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'SET_TOOL_ERASER': void;
    }
}

export class EraserTool implements ITool {
    public readonly id = 'eraser';
    private ctx: ToolContext;
    private session: LiveStrokeSession;

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        this.session = new LiveStrokeSession(ctx);
        this.ctx.eventBus.on('SET_TOOL_ERASER', () => {
            this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id);
        });
    }

    public isBusy() { return this.session.active; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = 'cell';
        this.ctx.activeBrush.useProfile(HardEraserProfile);
        this.ctx.eventBus.emit('SYNC_UI_SLIDERS', {
            size: this.ctx.activeBrush.profile.baseSize,
            opacity: this.ctx.activeBrush.profile.baseOpacity,
            minSize: this.ctx.activeBrush.profile.minSize || 1,
            maxSize: this.ctx.activeBrush.profile.maxSize || 100,
            profileId: 'eraser'
        });
    }

    public onDeactivate() { this.session.abort(); }

    public onPointerDown(data: PointerData) {
        this.session.begin('ERASE', this.id, data);
    }

    public onPointerMove(data: PointerData) {
        this.session.move(data);
    }

    public async onPointerUp(_data: PointerData) {
<<<<<<< HEAD
        await this.session.end();
=======
        if (!this.drawing) return;
        this.drawing = false;

        this.ctx.activeBrush.endStroke(this.ctx.engine.getActiveLayerContext());

        const event = await this.ctx.history.commitStroke();
        if (event) {
            await this.ctx.storage.saveEvent(event);
            event.isSaved = true;
            this.ctx.history.enforceRamLimit();
        }
        ObjectPool.reset();
>>>>>>> develop
    }
}

ToolRegistry.register({ id: 'eraser', factory: (ctx) => new EraserTool(ctx), downShortcut: 'e', isSticky: true });
