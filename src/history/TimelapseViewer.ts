// src/history/TimelapseViewer.ts
//
// Timelapse Dual — modo 1: REPRODUCCIÓN EN VIVO sobre el lienzo infinito.
//
//   • El lienzo pasa a sólo lectura (engine.inputLocked) y el CanvasRebuilder se
//     suspende: la escena del motor la controla el reproductor.
//   • Cada paso muestra el prefijo del spine (TimelapseSequence) con el mismo
//     renderer GPU, así que pan/zoom con la rueda siguen funcionando mientras
//     se reproduce y el resultado es idéntico al lienzo.
//   • Barra flotante: play/pausa, slider (seek instantáneo), velocidad,
//     "Exportar video" (modo 2: export por Artboard, ExportManager) y cerrar.
//   • Al terminar queda en pausa sobre el resultado final; Esc / ✕ restaura la
//     cámara y la escena vigente.

import type { CanvasEngine } from '../core/engine/CanvasEngine';
import type { HistoryManager } from '../history/HistoryManager';
import type { StorageManager } from '../storage/StorageManager';
import type { CanvasRebuilder } from '../core/render/CanvasRebuilder';
import type { ViewportManager } from '../core/camera/ViewportManager';
import type { EventBus } from '../input/EventBus';
import { TimelapseSequence } from './timelapse/TimelapseSequence';

const MS_PER_WEIGHT_BASE = 40;
const FIT_MARGIN = 0.08;

interface CameraSnapshot { x: number; y: number; zoom: number; angle: number; scaleX: number }

export class TimelapseViewer {
    private engine: CanvasEngine;
    private history: HistoryManager;
    private rebuilder: CanvasRebuilder;
    private viewport: ViewportManager;
    private eventBus: EventBus;

    private seq: TimelapseSequence | null = null;
    private playing = false;
    private paused = false;
    private speed = 1;
    /** Posición de reproducción en unidades de peso. */
    private position = 0;
    private shownStep = -2;
    private lastTs: number | null = null;
    private rafId = 0;
    private camera: CameraSnapshot | null = null;
    private finish: (() => void) | null = null;

    private bar: HTMLDivElement | null = null;
    private dragging = false;

    constructor(
        engine: CanvasEngine,
        history: HistoryManager,
        _storage: StorageManager,
        rebuilder: CanvasRebuilder,
        viewport: ViewportManager,
        eventBus: EventBus,
    ) {
        this.engine = engine;
        this.history = history;
        this.rebuilder = rebuilder;
        this.viewport = viewport;
        this.eventBus = eventBus;
    }

    public isPlaying(): boolean { return this.playing; }

    /** Reproduce hasta que el usuario cierre el visor. */
    public async play(): Promise<void> {
        if (this.playing) return;

        const seq = new TimelapseSequence(this.history.getTimelineSpine());
        if (seq.drawCount === 0) { alert('No hay trazos para reproducir.'); return; }

        this.playing = true;
        this.seq = seq;
        this.engine.inputLocked = true;
        this.rebuilder.suspended = true;
        this.engine.container.style.cursor = 'default';

        this.showBar();
        this.setStatus('Cargando trazos…');
        await seq.preloadData(this.rebuilder);
        if (!this.playing) return;

        this.saveCamera();
        this.fitToContent();

        this.paused = false;
        this.speed = 1;
        this.position = 0;
        this.shownStep = -2;
        this.lastTs = null;
        this.showStep(-1);
        this.updatePlayIcon();

        await new Promise<void>((resolve) => {
            this.finish = resolve;
            this.rafId = requestAnimationFrame(this.tick);
        });
    }

    /** Cierra el visor y restaura el lienzo. */
    public close(): void {
        if (!this.playing) return;
        cancelAnimationFrame(this.rafId);
        this.playing = false;
        this.hideBar();
        this.seq = null;

        this.rebuilder.suspended = false;
        this.engine.inputLocked = false;
        this.rebuilder.syncSceneNow();
        this.restoreCamera();
        this.eventBus.emit('SYNC_LAYERS_CSS');

        const done = this.finish;
        this.finish = null;
        done?.();
    }

    // ── Bucle ─────────────────────────────────────────────────────────────

    private tick = (ts: number): void => {
        if (!this.playing || !this.seq) return;
        const seq = this.seq;

        if (!this.paused && !this.dragging) {
            if (this.lastTs !== null) {
                const dt = Math.min(250, ts - this.lastTs); // evita saltos tras pestaña inactiva
                this.position += (dt * this.speed) / MS_PER_WEIGHT_BASE;
            }
            if (this.position >= seq.totalWeight) {
                this.position = seq.totalWeight;
                this.paused = true;
                this.updatePlayIcon();
            }
            this.showStep(seq.stepAtWeight(this.position));
        }
        this.lastTs = ts;
        this.rafId = requestAnimationFrame(this.tick);
    };

    private showStep(step: number): void {
        if (!this.seq || step === this.shownStep) return;
        this.shownStep = step;
        const scene = this.seq.sceneAt(step);
        this.engine.setScene(scene);
        // Las imágenes se cargan asíncronamente; el motor redibuja al llegar
        this.updateSlider();
    }

    private seekToFraction(f: number): void {
        if (!this.seq) return;
        this.position = Math.max(0, Math.min(1, f)) * this.seq.totalWeight;
        this.showStep(this.seq.stepAtWeight(this.position));
        this.updateSlider();
    }

    // ── Cámara ────────────────────────────────────────────────────────────

    private saveCamera(): void {
        const v = this.viewport;
        this.camera = { x: v.x, y: v.y, zoom: v.zoom, angle: v.angle, scaleX: v.scaleX };
    }

    private restoreCamera(): void {
        if (!this.camera) return;
        const v = this.viewport;
        v.x = this.camera.x; v.y = this.camera.y; v.zoom = this.camera.zoom;
        v.angle = this.camera.angle; v.scaleX = this.camera.scaleX;
        v.applyTransform();
        this.camera = null;
    }

    /** Encuadra el contenido final (unido al artboard) para ver todo el proceso. */
    private fitToContent(): void {
        if (!this.seq) return;
        const final = this.seq.sceneAt(this.seq.length - 1).worldBounds();
        const ab = this.engine.artboard.rect;
        let minX = ab.x, minY = ab.y, maxX = ab.x + ab.width, maxY = ab.y + ab.height;
        if (final) {
            minX = Math.min(minX, final.minX); minY = Math.min(minY, final.minY);
            maxX = Math.max(maxX, final.maxX); maxY = Math.max(maxY, final.maxY);
        }
        const mx = (maxX - minX) * FIT_MARGIN, my = (maxY - minY) * FIT_MARGIN;
        this.viewport.fitRect({ x: minX - mx, y: minY - my, width: maxX - minX + 2 * mx, height: maxY - minY + 2 * my });
    }

    // ── UI ────────────────────────────────────────────────────────────────

    private showBar(): void {
        TimelapseViewer.injectStyles();
        const bar = document.createElement('div');
        bar.id = 'tl-bar';
        bar.innerHTML = `
            <span class="tl-badge"><span class="tl-dot"></span>Timelapse</span>
            <button id="tl-playpause" class="tl-icon" title="Reproducir / Pausa (Espacio)">
                <svg id="tl-pause-icon" width="18" height="18" viewBox="0 0 20 20" fill="currentColor"><rect x="4" y="3" width="4" height="14" rx="1"/><rect x="12" y="3" width="4" height="14" rx="1"/></svg>
                <svg id="tl-play-icon" width="18" height="18" viewBox="0 0 20 20" fill="currentColor" style="display:none"><path d="M5 3L17 10L5 17V3Z"/></svg>
            </button>
            <div id="tl-slider-wrap">
                <div id="tl-slider-track"><div id="tl-slider-fill"></div><div id="tl-slider-thumb"></div></div>
                <div id="tl-time"><span id="tl-current">0</span> / <span id="tl-total">0</span> trazos</div>
            </div>
            <div id="tl-speed-wrap">
                <button class="tl-speed-btn tl-speed-active" data-speed="1">1×</button>
                <button class="tl-speed-btn" data-speed="2">2×</button>
                <button class="tl-speed-btn" data-speed="4">4×</button>
                <button class="tl-speed-btn" data-speed="8">8×</button>
            </div>
            <button id="tl-export" class="tl-text-btn" title="Exportar video del Artboard">Exportar video</button>
            <button id="tl-close" class="tl-icon" title="Cerrar (Esc)">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none"><path d="M2 2L16 16M16 2L2 16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            </button>`;
        document.body.appendChild(bar);
        this.bar = bar;

        const total = bar.querySelector('#tl-total');
        if (total && this.seq) total.textContent = String(this.seq.drawCount);

        bar.querySelector('#tl-close')!.addEventListener('click', () => this.close());
        bar.querySelector('#tl-playpause')!.addEventListener('click', () => this.togglePause());
        bar.querySelector('#tl-export')!.addEventListener('click', () => {
            if (!this.paused) this.togglePause();
            this.eventBus.emit('DOWNLOAD_VIDEO');
        });
        bar.querySelectorAll<HTMLButtonElement>('.tl-speed-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this.speed = parseFloat(btn.dataset.speed || '1');
                bar.querySelectorAll('.tl-speed-btn').forEach(b => b.classList.remove('tl-speed-active'));
                btn.classList.add('tl-speed-active');
            });
        });

        const track = bar.querySelector<HTMLDivElement>('#tl-slider-track')!;
        const frac = (clientX: number) => {
            const r = track.getBoundingClientRect();
            return (clientX - r.left) / r.width;
        };
        track.addEventListener('pointerdown', (e) => {
            this.dragging = true;
            track.setPointerCapture(e.pointerId);
            this.seekToFraction(frac(e.clientX));
            e.preventDefault();
        });
        track.addEventListener('pointermove', (e) => { if (this.dragging) this.seekToFraction(frac(e.clientX)); });
        const end = () => { this.dragging = false; this.lastTs = null; };
        track.addEventListener('pointerup', end);
        track.addEventListener('pointercancel', end);

        window.addEventListener('keydown', this.onKey, true);
    }

    private hideBar(): void {
        window.removeEventListener('keydown', this.onKey, true);
        this.bar?.remove();
        this.bar = null;
    }

    private onKey = (e: KeyboardEvent): void => {
        if (!this.playing) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.close(); }
        else if (e.key === ' ') { e.preventDefault(); e.stopImmediatePropagation(); this.togglePause(); }
    };

    private togglePause(): void {
        if (!this.seq) return;
        // Al final: volver a empezar
        if (this.paused && this.position >= this.seq.totalWeight) this.position = 0;
        this.paused = !this.paused;
        this.lastTs = null;
        this.updatePlayIcon();
    }

    private updatePlayIcon(): void {
        if (!this.bar) return;
        const pause = this.bar.querySelector<SVGElement>('#tl-pause-icon');
        const play = this.bar.querySelector<SVGElement>('#tl-play-icon');
        if (pause) pause.style.display = this.paused ? 'none' : 'block';
        if (play) play.style.display = this.paused ? 'block' : 'none';
    }

    private setStatus(text: string): void {
        const t = this.bar?.querySelector('#tl-time');
        if (t) t.textContent = text;
    }

    private updateSlider(): void {
        if (!this.bar || !this.seq) return;
        const pct = this.seq.totalWeight > 0 ? (this.position / this.seq.totalWeight) * 100 : 0;
        const fill = this.bar.querySelector<HTMLDivElement>('#tl-slider-fill');
        const thumb = this.bar.querySelector<HTMLDivElement>('#tl-slider-thumb');
        if (fill) fill.style.width = `${pct}%`;
        if (thumb) thumb.style.left = `${pct}%`;
        const time = this.bar.querySelector('#tl-time');
        if (time && !time.querySelector('#tl-current')) {
            time.innerHTML = `<span id="tl-current">0</span> / <span id="tl-total">${this.seq.drawCount}</span> trazos`;
        }
        const current = this.bar.querySelector('#tl-current');
        if (current) current.textContent = String(this.seq.drawsAt(this.shownStep));
    }

    private static stylesInjected = false;
    private static injectStyles(): void {
        if (this.stylesInjected) return;
        this.stylesInjected = true;
        const style = document.createElement('style');
        style.id = 'tl-styles';
        style.textContent = `
            #tl-bar { position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:999999;display:flex;align-items:center;gap:14px;padding:10px 14px;width:min(860px,calc(100vw - 32px));box-sizing:border-box;background:rgba(22,22,24,0.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.08);border-radius:14px;box-shadow:0 16px 48px rgba(0,0,0,0.35);user-select:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
            #tl-bar .tl-badge { display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;color:rgba(255,255,255,0.55);flex-shrink:0; }
            #tl-bar .tl-dot { width:7px;height:7px;border-radius:50%;background:#e74c3c;box-shadow:0 0 0 3px rgba(231,76,60,0.25); }
            #tl-bar .tl-icon { width:34px;height:34px;border:none;background:rgba(255,255,255,0.1);border-radius:50%;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s; }
            #tl-bar .tl-icon:hover { background:rgba(255,255,255,0.18); }
            #tl-slider-wrap { flex:1;min-width:80px;display:flex;flex-direction:column;gap:6px; }
            #tl-slider-track { position:relative;height:4px;background:rgba(255,255,255,0.15);border-radius:2px;cursor:pointer;touch-action:none; }
            #tl-slider-track::before { content:"";position:absolute;inset:-10px 0; }
            #tl-slider-fill { position:absolute;left:0;top:0;height:4px;width:0%;background:#fff;border-radius:2px;pointer-events:none; }
            #tl-slider-thumb { position:absolute;top:50%;left:0%;width:12px;height:12px;background:#fff;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none;box-shadow:0 0 0 3px rgba(255,255,255,0.15); }
            #tl-time { font-size:11px;color:rgba(255,255,255,0.4);font-variant-numeric:tabular-nums; }
            #tl-speed-wrap { display:flex;gap:3px;flex-shrink:0; }
            .tl-speed-btn { padding:5px 8px;border:1px solid rgba(255,255,255,0.12);background:transparent;border-radius:6px;color:rgba(255,255,255,0.45);font-size:11px;cursor:pointer; }
            .tl-speed-btn:hover { background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.8); }
            .tl-speed-active { background:rgba(255,255,255,0.14)!important;border-color:rgba(255,255,255,0.3)!important;color:#fff!important; }
            #tl-bar .tl-text-btn { padding:7px 12px;border:none;border-radius:8px;background:#0066cc;color:#fff;font-size:12px;font-weight:500;cursor:pointer;flex-shrink:0; }
            #tl-bar .tl-text-btn:hover { background:#0a74e0; }
            @media (max-width:640px) { #tl-bar .tl-badge, #tl-speed-wrap .tl-speed-btn[data-speed="8"] { display:none; } #tl-bar { gap:8px; } }`;
        document.head.appendChild(style);
    }
}
