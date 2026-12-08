// src/history/commands/ImageCommand.ts
//
// Imagen del moodboard. No genera stamps: el renderer la dibuja como textura
// (quad con la matriz acumulada de TRANSFORM), dentro del orden de su capa.

import type { ICommand } from './ICommand';
import type { TimelineEvent } from '../TimelineTypes';
import type { StorageManager } from '../../storage/StorageManager';
import type { BrushEngine } from '../../core/render/BrushEngine';
import type { StampSink } from '../../core/render/gpu/StampSink';
import { CommandFactory } from './CommandFactory';

export class ImageCommand implements ICommand {
    private event: TimelineEvent;
    public transform?: number[];

    constructor(event: TimelineEvent, _brush: BrushEngine) {
        this.event = event;
    }

    public get id() { return this.event.id; }
    public get type() { return this.event.type; }
    public get bbox() { return this.event.bbox; }

    public async loadDataIfNeeded(_storage: StorageManager): Promise<void> { }

    public execute(_sink: StampSink): void { }

    public getRawData(): ArrayBuffer | null { return null; }
}

CommandFactory.register('IMAGE', ImageCommand);
