// src/history/commands/NudgeCommand.ts
//
// Empuje / Nudge vectorial (NudgeModel en TopHatch.Concepts.Core).
// El evento NUDGE transporta los puntos deformados de cada trazo afectado.
// computeTimelineState() los aplica como `dataOverrides`, de modo que Undo/Redo
// es declarativo: deshacer el NUDGE restaura automáticamente los puntos previos.

import type { ICommand, CommandContext } from './ICommand';
import type { TimelineEvent } from '../TimelineTypes';
import type { StorageManager } from '../../storage/StorageManager';
import type { BrushEngine } from '../../core/render/BrushEngine';
import type { BoundingBox } from '../../core/math/BoundingBox';
import type { StampSink } from '../../core/render/gpu/StampSink';
import { CommandFactory } from './CommandFactory';

export class NudgeCommand implements ICommand {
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

    public get targetIds(): string[] {
        return (this.event.nudgePayloads ?? []).map(p => p.id);
    }

    public async onAfterUndo(ctx: CommandContext): Promise<void> {
        ctx.eventBus.emit('REQUEST_TRANSFORM_HANDLE_REFRESH', { targetIds: this.targetIds });
    }

    public async onAfterRedo(ctx: CommandContext): Promise<void> {
        ctx.eventBus.emit('REQUEST_TRANSFORM_HANDLE_REFRESH', { targetIds: this.targetIds });
    }
}

CommandFactory.register('NUDGE', NudgeCommand);
