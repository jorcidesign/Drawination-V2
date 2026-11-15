// src/core/images/ImageImporter.ts
//
// Moodboard: importa imágenes al lienzo infinito como eventos IMAGE.
//
// Flujo inspirado en Excalidraw (packages/excalidraw/data/blob.ts + image.ts):
//   • Entradas: Drag & Drop, Ctrl+V (clipboard) y selector de archivos.
//   • Validación de MIME, normalización (SVG → raster) y reducción de imágenes
//     enormes antes de persistir (Excalidraw limita el lado mayor; aquí 4096 px).
//   • La imagen se coloca centrada en el punto de inserción y escalada para caber
//     en ~60 % del viewport, sin superar su tamaño natural.
//   • Persistencia: el Blob viaja dentro del evento (IndexedDB / structured clone).

import type { CanvasEngine } from '../engine/CanvasEngine';
import type { ViewportManager } from '../camera/ViewportManager';
import type { HistoryManager } from '../../history/HistoryManager';
import type { StorageManager } from '../../storage/StorageManager';
import type { CanvasRebuilder } from '../render/CanvasRebuilder';
import type { EventBus } from '../../input/EventBus';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'IMPORT_IMAGE': void;
        'IMAGE_IMPORTED': { id: string };
    }
}

const SUPPORTED_MIME = new Set([
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/svg+xml',
]);
const MAX_SIDE = 4096;
const VIEW_FILL = 0.6;

export class ImageImporter {
    private engine: CanvasEngine;
    private viewport: ViewportManager;
    private history: HistoryManager;
    private storage: StorageManager;
    private rebuilder: CanvasRebuilder;
    private eventBus: EventBus;
    private fileInput: HTMLInputElement;

    constructor(
        engine: CanvasEngine,
        viewport: ViewportManager,
        history: HistoryManager,
        storage: StorageManager,
        rebuilder: CanvasRebuilder,
        eventBus: EventBus,
    ) {
        this.engine = engine;
        this.viewport = viewport;
        this.history = history;
        this.storage = storage;
        this.rebuilder = rebuilder;
        this.eventBus = eventBus;

        this.fileInput = document.createElement('input');
        this.fileInput.type = 'file';
        this.fileInput.accept = [...SUPPORTED_MIME].join(',');
        this.fileInput.multiple = true;
        this.fileInput.style.display = 'none';
        document.body.appendChild(this.fileInput);
        this.fileInput.addEventListener('change', () => {
            const files = Array.from(this.fileInput.files ?? []);
            this.fileInput.value = '';
            void this.importFiles(files, null);
        });

        eventBus.on('IMPORT_IMAGE', () => this.fileInput.click());

        const target = engine.container;
        target.addEventListener('dragover', (e) => {
            if (e.dataTransfer?.types.includes('Files')) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
            }
        });
        target.addEventListener('drop', (e) => {
            const files = Array.from(e.dataTransfer?.files ?? []).filter(f => SUPPORTED_MIME.has(f.type));
            if (files.length === 0) return;
            e.preventDefault();
            const rect = target.getBoundingClientRect();
            void this.importFiles(files, { x: e.clientX - rect.left, y: e.clientY - rect.top });
        });

        window.addEventListener('paste', (e) => {
            const el = document.activeElement as HTMLElement | null;
            if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
            const files: File[] = [];
            for (const item of Array.from(e.clipboardData?.items ?? [])) {
                if (item.kind === 'file' && SUPPORTED_MIME.has(item.type)) {
                    const f = item.getAsFile();
                    if (f) files.push(f);
                }
            }
            if (files.length === 0) return;
            e.preventDefault();
            void this.importFiles(files, null);
        });
    }

    /** Importa archivos; `screenPoint` en px CSS (null = centro del viewport). */
    public async importFiles(files: File[], screenPoint: { x: number; y: number } | null): Promise<void> {
        const state = this.history.getState();
        if (state.layersState.get(state.derivedActiveLayerIndex)?.locked) {
            console.info('🔒 Capa bloqueada. Importación de imagen ignorada.');
            return;
        }

        const center = screenPoint ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        let offset = 0;
        for (const file of files) {
            if (!SUPPORTED_MIME.has(file.type)) continue;
            try {
                const prepared = await prepareImage(file);
                const world = this.viewport.screenToCanvas(center.x + offset, center.y + offset);

                // Escala de colocación: que quepa en ~60 % del viewport, sin agrandar
                const viewW = (window.innerWidth * VIEW_FILL) / this.viewport.zoom;
                const viewH = (window.innerHeight * VIEW_FILL) / this.viewport.zoom;
                const fit = Math.min(1, viewW / prepared.width, viewH / prepared.height);
                const w = prepared.width * fit;
                const h = prepared.height * fit;

                const event = this.history.commitImage(prepared.blob, w, h, world.x - w / 2, world.y - h / 2, file.name);
                await this.storage.saveEvent(event);
                event.isSaved = true;
                this.eventBus.emit('IMAGE_IMPORTED', { id: event.id });
                offset += 24;
            } catch (err) {
                console.error('[ImageImporter] No se pudo importar', file.name, err);
            }
        }
        await this.rebuilder.rebuild();
        this.engine.requestRender();
    }
}

async function prepareImage(file: File): Promise<{ blob: Blob; width: number; height: number }> {
    let source: ImageBitmap | HTMLImageElement;
    if (file.type === 'image/svg+xml') {
        source = await loadSvg(file);
    } else {
        source = await createImageBitmap(file);
    }
    const width = 'naturalWidth' in source ? source.naturalWidth : source.width;
    const height = 'naturalHeight' in source ? source.naturalHeight : source.height;
    if (!width || !height) throw new Error('Imagen sin dimensiones');

    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const needsRaster = file.type === 'image/svg+xml' || scale < 1 || file.type === 'image/gif';
    if (!needsRaster) {
        if ('close' in source) source.close();
        return { blob: file, width, height };
    }

    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    if ('close' in source) source.close();
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const blob = await canvas.convertToBlob({ type, quality: 0.92 });
    return { blob, width: w, height: h };
}

function loadSvg(file: File): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            // SVG sin tamaño intrínseco: tamaño por defecto
            if (!img.naturalWidth || !img.naturalHeight) { img.width = 1024; img.height = 1024; }
            URL.revokeObjectURL(url);
            resolve(img);
        };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
    });
}
