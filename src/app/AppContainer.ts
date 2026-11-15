// src/app/AppContainer.ts
import { CanvasEngine } from '../core/engine/CanvasEngine';
import { EventBus } from '../input/EventBus';
import { StorageManager } from '../storage/StorageManager';
import { CacheManager } from '../history/CacheManager';
import { HistoryManager } from '../history/HistoryManager';
import { InputManager } from '../input/InputManager';
import { ShortcutManager } from '../input/ShortcutManager';
import { ViewportManager } from '../core/camera/ViewportManager';
import { BrushEngine } from '../core/render/BrushEngine';
import { PencilProfile } from '../core/render/profiles/PencilProfiles';
import { TimelapseViewer } from '../history/TimelapseViewer';
import { SelectionManager } from '../core/selection/SelectionManager';
import { CanvasRebuilder } from '../core/render/CanvasRebuilder';
import { ToolManager } from '../tools/core/ToolManager';
import { UndoRedoController } from '../history/UndoRedoController';
import { WorkspaceController } from './WorkspaceController';
import { LayerManager } from '../core/engine/LayerManager';
import { ImageImporter } from '../core/images/ImageImporter';
import { NewProjectModal, CANVAS_PRESETS } from '../ui/panels/NewProjectModal';
import '../ui/tokens/design-tokens.css';
import '../ui/tokens/base.css';

const CANVAS_SIZE_KEY = 'drawination_canvas_size';

export const INITIAL_BRUSH_COLOR = '#2280cf';

function getSavedCanvasSize(): { width: number; height: number } {
    try {
        const saved = localStorage.getItem(CANVAS_SIZE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            const validPreset = CANVAS_PRESETS.find(
                p => p.width === parsed.width && p.height === parsed.height
            );
            if (validPreset) return { width: parsed.width, height: parsed.height };
        }
    } catch (_) { }
    return { width: 1180, height: 1180 };
}

function saveCanvasSize(width: number, height: number): void {
    try {
        localStorage.setItem(CANVAS_SIZE_KEY, JSON.stringify({ width, height }));
    } catch (_) { }
}

export class AppContainer {
    public eventBus: EventBus;
    public storage: StorageManager;
    public cache: CacheManager;
    public engine: CanvasEngine;
    public viewport: ViewportManager;
    public input: InputManager;
    public shortcuts: ShortcutManager;
    public activeBrush: BrushEngine;
    public history: HistoryManager;
    public timelapseViewer: TimelapseViewer;
    public selection: SelectionManager;
    public rebuilder: CanvasRebuilder;
    public undoRedoController: UndoRedoController;
    public toolManager: ToolManager;
    public workspaceController: WorkspaceController;
    public layerManager: LayerManager;
    public imageImporter: ImageImporter;
    public newProjectModal: NewProjectModal;

    constructor(containerEl: HTMLElement) {
        const { width, height } = getSavedCanvasSize();

        // Motor WebGL2 a pantalla completa (lienzo infinito + artboard flotante)
        this.engine = new CanvasEngine(width, height);
        containerEl.appendChild(this.engine.container);

        this.eventBus = new EventBus();
        this.storage = new StorageManager();
        this.shortcuts = new ShortcutManager();
        this.selection = new SelectionManager();
        this.cache = new CacheManager();

        this.viewport = new ViewportManager();
        this.viewport.setEventBus(this.eventBus);
        this.engine.attachViewport(this.viewport);

        requestAnimationFrame(() => {
            this.viewport.fitRect(this.engine.artboard.rect);
        });

        this.input = new InputManager(this.engine.container);
        this.activeBrush = new BrushEngine(PencilProfile);
        this.activeBrush.color = INITIAL_BRUSH_COLOR;

        const workerUrl = new URL('../workers/CompressionWorker.ts', import.meta.url);
        const worker = new Worker(workerUrl, { type: 'module' });

        this.history = new HistoryManager(this.engine, worker, this.cache);
        (this.history as any).eventBus = this.eventBus;

        this.rebuilder = new CanvasRebuilder(
            this.engine,
            this.history,
            this.storage,
            this.selection,
        );

        this.timelapseViewer = new TimelapseViewer(
            this.engine,
            this.history,
            this.storage,
            this.rebuilder,
            this.viewport,
            this.eventBus,
        );

        this.newProjectModal = new NewProjectModal(
            this.eventBus,
            () => this.history.getTimelineSpine().length > 0
        );

        const commandContext = {
            rebuilder: this.rebuilder,
            selection: this.selection,
            eventBus: this.eventBus,
            activeBrush: this.activeBrush,
            engine: this.engine,
        };

        this.undoRedoController = new UndoRedoController(
            this.history,
            this.rebuilder,
            this.activeBrush,
            this.eventBus,
            commandContext,
            this.storage,
        );

        this.layerManager = new LayerManager(this.engine, this.history, this.eventBus);

        this.toolManager = new ToolManager();
        this.toolManager.bootstrap({
            engine: this.engine,
            viewport: this.viewport,
            history: this.history,
            storage: this.storage,
            activeBrush: this.activeBrush,
            eventBus: this.eventBus,
            selection: this.selection,
            rebuilder: this.rebuilder,
            undoRedoController: this.undoRedoController,
        }, this.shortcuts);

        this.toolManager.setDefaultTool('pencil');

        this.imageImporter = new ImageImporter(
            this.engine,
            this.viewport,
            this.history,
            this.storage,
            this.rebuilder,
            this.eventBus,
        );

        this.workspaceController = new WorkspaceController(
            this.engine,
            this.input,
            this.shortcuts,
            this.history,
            this.timelapseViewer,
            this.activeBrush,
            this.storage,
            this.viewport,
            this.eventBus,
            this.selection,
            this.rebuilder,
            this.toolManager,
            this.undoRedoController,
            this.newProjectModal,
            saveCanvasSize,
        );
    }

    public async start() {
        await this.storage.init();

        const savedTimeline = await this.storage.loadTimeline();
        if (savedTimeline.length === 0) {
            this.rebuilder.syncSceneNow();
            return;
        }

        this.history.timeline = savedTimeline;
        this.history.rebuildSpatialGrid();

        // V1: no hay checkpoints raster. La escena se sincroniza y los datos de
        // los trazos visibles se cargan desde IndexedDB bajo demanda (culling).
        console.info(`[AppContainer] 🔄 Escena WebGL2. Timeline: ${savedTimeline.length} eventos.`);
        await this.rebuilder.rebuild(this.activeBrush);
    }
}
