// src/core/engine/LayerManager.ts
//
// V1: las capas son FBOs gestionados por el motor WebGL2. Este manager traduce el
// estado de capas del timeline (orden, opacidad, visibilidad, creación/borrado,
// merge) en una nueva Scene y notifica a la UI. Ya no toca estilos CSS.

import type { CanvasEngine } from './CanvasEngine';
import type { HistoryManager } from '../../history/HistoryManager';
import type { EventBus } from '../../input/EventBus';
import { buildSceneFromState } from '../render/gpu/Scene';

export class LayerManager {
    private engine: CanvasEngine;
    private history: HistoryManager;
    private eventBus: EventBus;

    constructor(engine: CanvasEngine, history: HistoryManager, eventBus: EventBus) {
        this.engine = engine;
        this.history = history;
        this.eventBus = eventBus;

        eventBus.on('SYNC_LAYERS_CSS', () => this.syncDOM());
    }

    public syncDOM() {
        const state = this.history.getState();

        this.engine.activeLayerIndex = state.derivedActiveLayerIndex;
        this.engine.setScene(buildSceneFromState(state));

        this.eventBus.emit('LAYERS_STATE_CHANGED', {
            createdLayers: Array.from(state.createdLayers),
            layersState: state.layersState,
            activeLayerIndex: state.derivedActiveLayerIndex,
            layerOrder: state.layerOrder
        });
    }
}
