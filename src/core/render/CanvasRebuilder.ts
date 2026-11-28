// src/core/render/CanvasRebuilder.ts
//
// V1: "rebuild" ya no redibuja píxeles. Sincroniza la Scene del motor WebGL2 con
// el TimelineState vigente (undo/redo, transform, capas, nudge, imágenes) y
// carga perezosamente desde IndexedDB los datos binarios de los trazos cuya
// geometría GPU aún no existe. El re-rasterizado ocurre en el siguiente frame.

import type { CanvasEngine } from '../engine/CanvasEngine';
import type { HistoryManager } from '../../history/HistoryManager';
import type { StorageManager } from '../../storage/StorageManager';
import type { BrushEngine } from './BrushEngine';
import type { SelectionManager } from '../selection/SelectionManager';
import { buildSceneFromState } from './gpu/Scene';

export class CanvasRebuilder {
    private engine: CanvasEngine;
    private history: HistoryManager;
    private storage: StorageManager;
    private loading = new Set<string>();
    private syncChain: Promise<void> = Promise.resolve();
    /**
     * Mientras es true (timelapse en vivo) la escena del motor la controla otro
     * componente: las sincronizaciones con el estado vigente se ignoran.
     */
    public suspended = false;

    constructor(
        engine: CanvasEngine,
        history: HistoryManager,
        storage: StorageManager,
        _selection: SelectionManager,
    ) {
        this.engine = engine;
        this.history = history;
        this.storage = storage;

        this.engine.onMissingData = (ids) => { void this.loadMissing(ids); };
    }

    /** Compat: firma original `rebuild(brush)`. */
    public async rebuild(_activeBrush?: BrushEngine): Promise<void> {
        // Serializar sincronizaciones para que no se pisen escenas viejas
        this.syncChain = this.syncChain.then(() => this.syncScene()).catch(err => {
            console.error('[CanvasRebuilder] Error sincronizando escena', err);
        });
        return this.syncChain;
    }

    /** Reconstruye la escena de forma síncrona (sin esperar datos). */
    public syncSceneNow(): void {
        if (this.suspended) return;
        const state = this.history.getState();
        this.engine.activeLayerIndex = state.derivedActiveLayerIndex;
        this.engine.setScene(buildSceneFromState(state));
    }

    private async syncScene(): Promise<void> {
        if (this.suspended) return;
        const state = this.history.getState();
        const scene = buildSceneFromState(state);

        // Precargar datos de trazos visibles sin geometría para evitar parpadeos
        const missing = this.engine.geometry.missing(scene.items);
        if (missing.length > 0) await this.loadMissing(missing, false);

        // La escena pudo cambiar mientras cargábamos: usar el estado más reciente
        if (this.suspended) return;
        const latest = this.history.getState();
        this.engine.activeLayerIndex = latest.derivedActiveLayerIndex;
        this.engine.setScene(latest === state ? scene : buildSceneFromState(latest));

        const bus = (this.history as any).eventBus;
        if (bus) bus.emit('SYNC_LAYERS_CSS');
    }

    /** Carga desde IndexedDB los datos de los ids indicados y redibuja. */
    public async loadMissing(ids: string[], invalidate = true): Promise<void> {
        const toLoad = ids.filter(id => !this.loading.has(id));
        if (toLoad.length === 0) return;
        for (const id of toLoad) this.loading.add(id);
        try {
            const batch = await this.storage.loadEventDataBatch(toLoad);
            const { active } = this.history.getState();
            const byId = new Map(active.map(e => [e.id, e]));
            for (const [id, buffer] of batch.entries()) {
                const ev = byId.get(id) ?? this.history.timeline.find(e => e.id === id);
                if (ev) ev.data = buffer;
            }
        } finally {
            for (const id of toLoad) this.loading.delete(id);
        }
        if (invalidate) this.engine.invalidateAll();
    }
}
