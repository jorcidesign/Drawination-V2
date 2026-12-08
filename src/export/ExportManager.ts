// src/export/ExportManager.ts
//
// V1 (WebGL2 + Infinite Canvas): toda exportación se hace POR ARTBOARD.
// El Artboard Flotante es la cámara virtual: PNG y video renderizan su región
// del mundo con renderRegionToCanvas (por tiles ≤ 2048 px, ≈ Tile Exports de
// Concepts), sin depender del zoom/pan de pantalla.
//
//   • PNG  : artboard × EXPORT_SCALE, en tiles, con el fondo del proyecto.
//   • Video: intro (resultado final) → fundido → timelapse por prefijos del
//            spine (TimelapseSequence) → fundido → marca de agua.
//            El reloj es de pared: si un paso tarda en renderizar, se saltan
//            pasos para respetar la duración prevista.

import type { CanvasEngine } from '../core/engine/CanvasEngine';
import type { HistoryManager } from '../history/HistoryManager';
import type { CanvasRebuilder } from '../core/render/CanvasRebuilder';
import type { ArtboardRect } from '../core/engine/Artboard';
import { TimelapseSequence } from '../history/timelapse/TimelapseSequence';
import { buildSceneFromState } from '../core/render/gpu/Scene';

const EXPORT_SCALE = 2;
const MAX_PNG_SIDE = 16384;
const MAX_VIDEO_SIDE = 1920;
const INTRO_MS = 2_000;
const FADE_IN_MS = 500;
const FADE_OUT_MS = 500;
const WATERMARK_MS = 1_500;
const FIXED_MS = INTRO_MS + FADE_IN_MS + FADE_OUT_MS + WATERMARK_MS;
const MIN_TIMELAPSE_MS = 5_500;
const MAX_TIMELAPSE_MS = 25_500;
const MS_PER_WEIGHT = 50;
const VIDEO_FPS = 30;

export class ExportManager {
    private engine: CanvasEngine;
    private history: HistoryManager;
    private rebuilder: CanvasRebuilder;

    private _cancelled = false;
    private _overlay: HTMLDivElement | null = null;

    constructor(
        engine: CanvasEngine,
        history: HistoryManager,
        rebuilder: CanvasRebuilder,
    ) {
        this.engine = engine;
        this.history = history;
        this.rebuilder = rebuilder;
    }

    // ── PNG ───────────────────────────────────────────────────────────────

    public async exportPNG(): Promise<void> {
        const rect = this.engine.artboard.rect;
        const scale = Math.min(EXPORT_SCALE, MAX_PNG_SIDE / Math.max(rect.width, rect.height));
        const W = Math.max(1, Math.round(rect.width * scale));
        const H = Math.max(1, Math.round(rect.height * scale));

        const scene = buildSceneFromState(this.history.getState());
        const missing = this.engine.geometry.missing(scene.items);
        if (missing.length > 0) await this.rebuilder.loadMissing(missing, false);
        await this.engine.preloadImages(scene);

        const out = this.engine.renderRegionToCanvas(rect, W, H, { scene });
        this._downloadCanvas(out, `drawination_${this._timestamp()}.png`, 'image/png');
    }

    // ── Video (timelapse por artboard) ────────────────────────────────────

    public async exportVideo(): Promise<void> {
        if (!this._isMediaRecorderSupported()) {
            alert('Tu navegador no soporta grabación de video (MediaRecorder API). Prueba con Chrome o Edge.');
            return;
        }

        const seq = new TimelapseSequence(this.history.getTimelineSpine());
        if (seq.drawCount === 0) {
            alert('No hay trazos para exportar.');
            return;
        }

        this._cancelled = false;
        const timelapseMs = Math.max(MIN_TIMELAPSE_MS, Math.min(MAX_TIMELAPSE_MS, seq.totalWeight * MS_PER_WEIGHT));
        this._showOverlay(FIXED_MS + timelapseMs);
        this._setStatus('Cargando trazos…');

        try {
            await seq.preloadData(this.rebuilder);
            for (const idx of seq.imageStepIndices()) await this.engine.preloadImages(seq.sceneAt(idx));
            if (this._cancelled) return;

            const rect = this.engine.artboard.rect;
            const { W, H } = videoSize(rect);
            const finalScene = buildSceneFromState(this.history.getState());
            const finalFrame = this.engine.renderRegionToCanvas(rect, W, H, { scene: finalScene });
            const frame = document.createElement('canvas');

            const recCanvas = document.createElement('canvas');
            recCanvas.width = W;
            recCanvas.height = H;
            const ctx = recCanvas.getContext('2d')!;

            const stream = recCanvas.captureStream(VIDEO_FPS);
            const mimeType = this._getSupportedMimeType();
            const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
            const chunks: Blob[] = [];
            recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
            const recordingDone = new Promise<void>((resolve) => {
                recorder.onstop = () => {
                    if (!this._cancelled) {
                        const blob = new Blob(chunks, { type: mimeType });
                        const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
                        this._downloadBlob(blob, `drawination_timelapse_${this._timestamp()}.${ext}`);
                    }
                    resolve();
                };
            });
            const stop = async () => { recorder.stop(); await recordingDone; };

            recorder.start();

            // 1. Intro: resultado final
            ctx.drawImage(finalFrame, 0, 0);
            await this._sleep(INTRO_MS);
            if (this._cancelled) return await stop();

            // 2. Fundido a blanco
            await this._fade(ctx, W, H, '#ffffff', FADE_IN_MS);
            if (this._cancelled) return await stop();

            // 3. Timelapse: reloj de pared → paso
            const weightPerMs = seq.totalWeight / timelapseMs;
            const t0 = performance.now();
            let shown = -2;
            for (;;) {
                if (this._cancelled) return await stop();
                const elapsed = performance.now() - t0;
                const step = elapsed >= timelapseMs ? seq.length - 1 : seq.stepAtWeight(elapsed * weightPerMs);
                if (step !== shown) {
                    this.engine.renderRegionToCanvas(rect, W, H, { scene: seq.sceneAt(step) }, frame);
                    ctx.drawImage(frame, 0, 0);
                    shown = step;
                    const draws = seq.drawsAt(step);
                    this._updateProgress(draws, seq.drawCount);
                }
                if (elapsed >= timelapseMs) break;
                await this._nextFrame();
            }
            await this._sleep(400);

            // 4. Fundido de salida + marca de agua
            await this._fade(ctx, W, H, '#ffffff', FADE_OUT_MS);
            if (this._cancelled) return await stop();
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, W, H);
            this._drawWatermark(ctx, W, H);
            await this._sleep(WATERMARK_MS);

            await stop();
        } finally {
            this._hideOverlay();
            // La pantalla vuelve a la escena vigente
            this.engine.invalidateAll();
        }
    }

    // ── UI ────────────────────────────────────────────────────────────────

    private _showOverlay(totalMs: number): void {
        const overlay = document.createElement('div');
        overlay.id = 'export-overlay';
        const totalSec = Math.round(totalMs / 1000);
        const rect = this.engine.artboard.rect;

        overlay.innerHTML = `
            <div class="export-card">
                <div class="export-spinner"></div>
                <div class="export-title">Exportando video</div>
                <div class="export-sub">Artboard ${rect.width} × ${rect.height} · ~${totalSec}s</div>
                <div class="export-bar-wrap">
                    <div class="export-bar" id="export-bar"></div>
                </div>
                <div class="export-pct" id="export-pct">Preparando…</div>
                <button class="export-cancel" id="export-cancel">Cancelar</button>
            </div>
        `;

        const style = document.createElement('style');
        style.id = 'export-overlay-styles';
        style.textContent = `
            #export-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.72); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); z-index: 999999; display: flex; align-items: center; justify-content: center; }
            .export-card { background: #1c1c1e; border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 36px 40px; display: flex; flex-direction: column; align-items: center; gap: 14px; min-width: 320px; box-shadow: 0 24px 64px rgba(0,0,0,0.6); }
            .export-spinner { width: 36px; height: 36px; border: 3px solid rgba(255,255,255,0.12); border-top-color: #0066cc; border-radius: 50%; animation: export-spin 0.8s linear infinite; }
            @keyframes export-spin { to { transform: rotate(360deg); } }
            .export-title { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 17px; font-weight: 600; color: #ffffff; letter-spacing: -0.2px; }
            .export-sub { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; color: rgba(255,255,255,0.45); }
            .export-bar-wrap { width: 240px; height: 4px; background: rgba(255,255,255,0.1); border-radius: 2px; overflow: hidden; }
            .export-bar { height: 100%; width: 0%; background: #0066cc; border-radius: 2px; transition: width 0.1s ease; }
            .export-pct { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 12px; color: rgba(255,255,255,0.4); font-variant-numeric: tabular-nums; }
            .export-cancel { margin-top: 6px; padding: 8px 24px; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; color: rgba(255,255,255,0.6); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; cursor: pointer; transition: background 0.15s, color 0.15s; }
            .export-cancel:hover { background: rgba(231,76,60,0.2); border-color: rgba(231,76,60,0.4); color: #e74c3c; }
        `;

        document.head.appendChild(style);
        document.body.appendChild(overlay);
        this._overlay = overlay;

        document.getElementById('export-cancel')?.addEventListener('click', () => {
            this._cancelled = true;
            const btn = document.getElementById('export-cancel') as HTMLButtonElement;
            if (btn) { btn.textContent = 'Cancelando…'; btn.disabled = true; }
        });
    }

    private _setStatus(text: string): void {
        const label = document.getElementById('export-pct');
        if (label) label.textContent = text;
    }

    private _updateProgress(done: number, total: number): void {
        const pct = total > 0 ? Math.round((done / total) * 100) : 100;
        const bar = document.getElementById('export-bar');
        if (bar) bar.style.width = `${pct}%`;
        this._setStatus(`Trazo ${done} de ${total} (${pct}%)`);
    }

    private _hideOverlay(): void {
        this._overlay?.remove();
        this._overlay = null;
        document.getElementById('export-overlay-styles')?.remove();
    }

    private async _fade(ctx: CanvasRenderingContext2D, W: number, H: number, color: string, durationMs: number): Promise<void> {
        const steps = Math.max(1, Math.round((durationMs / 1000) * VIDEO_FPS));
        for (let i = 1; i <= steps; i++) {
            ctx.save();
            ctx.globalAlpha = 1 / (steps - i + 1); // fundido perceptualmente lineal
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, W, H);
            ctx.restore();
            await this._sleep(durationMs / steps);
        }
    }

    private _drawWatermark(ctx: CanvasRenderingContext2D, W: number, H: number): void {
        const cx = W / 2;
        const cy = H / 2;
        const k = Math.max(0.5, Math.min(W, H) / 1080);
        ctx.beginPath();
        ctx.arc(cx - 128 * k, cy - 2 * k, 9 * k, 0, Math.PI * 2);
        ctx.fillStyle = '#0066cc';
        ctx.fill();
        ctx.font = `500 ${34 * k}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = '#1a1a1a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('DrawinationV2', cx + 18 * k, cy);
        ctx.font = `400 ${16 * k}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = '#888888';
        ctx.fillText('Built with Drawination V2', cx, cy + 46 * k);
        ctx.font = `400 ${13 * k}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = '#0066cc';
        ctx.fillText('drawinationv2.vercel.app', cx, cy + 70 * k);
    }

    // ── Utilidades ────────────────────────────────────────────────────────

    private _nextFrame(): Promise<void> {
        return new Promise(r => requestAnimationFrame(() => r()));
    }

    private _downloadCanvas(canvas: HTMLCanvasElement, filename: string, type: string): void {
        canvas.toBlob((blob) => {
            if (!blob) return;
            this._downloadBlob(blob, filename);
        }, type, 1.0);
    }

    private _downloadBlob(blob: Blob, filename: string): void {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    private _timestamp(): string {
        const d = new Date();
        return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    }

    private _sleep(ms: number): Promise<void> {
        return new Promise(r => setTimeout(r, Math.max(0, ms)));
    }

    private _isMediaRecorderSupported(): boolean {
        return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported !== undefined;
    }

    private _getSupportedMimeType(): string {
        const types = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
        for (const type of types) {
            if (MediaRecorder.isTypeSupported(type)) return type;
        }
        return 'video/webm';
    }
}

/** Tamaño de video: artboard limitado a MAX_VIDEO_SIDE y con lados pares (H.264). */
function videoSize(rect: ArtboardRect): { W: number; H: number } {
    const s = Math.min(1, MAX_VIDEO_SIDE / Math.max(rect.width, rect.height));
    const even = (v: number) => Math.max(2, Math.round(v * s / 2) * 2);
    return { W: even(rect.width), H: even(rect.height) };
}
