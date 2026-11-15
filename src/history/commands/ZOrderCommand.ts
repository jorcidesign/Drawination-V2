// src/history/commands/ZOrderCommand.ts
//
// Organizar (traer al frente / adelantar / atrasar / enviar al fondo).
// No dibuja nada: computeTimelineState() reordena `active` según el evento, de
// modo que Undo/Redo y Timelapse son declarativos (igual que NUDGE).

import type { ICommand, CommandContext } from './ICommand';
import type { TimelineEvent } from '../TimelineTypes';
import type { StorageManager } from '../../storage/StorageManager';
import type { BrushEngine } from '../../core/render/BrushEngine';
import type { BoundingBox } from '../../core/math/BoundingBox';
import type { StampSink } from '../../core/render/gpu/StampSink';
import { CommandFactory } from './CommandFactory';

export class ZOrderCommand implements ICommand {
    private event: TimelineEvent;
    public transform?: number[];

    constructor(event: TimelineEvent, _brush: BrushEngine) {
        this.event = event;
    }

    public get id() { return this.event.id; }
    public get type() { return this.event.type; }
    public get bbox(): BoundingBox | undefined { return undefined; }

    public async loadDataIfNeeded(_storage: StorageManager): Promise<void> { }

    public execute(_sink: StampSink): void { }

    public getRawData(): ArrayBuffer | null { return null; }

    public async onAfterUndo(ctx: CommandContext): Promise<void> {
        ctx.eventBus.emit('REQUEST_TRANSFORM_HANDLE_REFRESH', { targetIds: this.event.targetIds ?? [] });
    }

    public async onAfterRedo(ctx: CommandContext): Promise<void> {
        ctx.eventBus.emit('REQUEST_TRANSFORM_HANDLE_REFRESH', { targetIds: this.event.targetIds ?? [] });
    }
}

CommandFactory.register('ZORDER', ZOrderCommand);
