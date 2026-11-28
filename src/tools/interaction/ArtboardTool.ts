// src/tools/interaction/ArtboardTool.ts
//
// Editor del Artboard Flotante (ArtboardEditor / ArtboardPreset en Concepts).
// El artboard es un rectángulo en el mundo infinito que define la región que se
// exporta (PNG, video timelapse). Esta herramienta permite:
//   • Mover (arrastrar dentro) y redimensionar (8 manijas; Shift = proporción).
//   • Presets, tamaño exacto (W×H) y "Ajustar al contenido".
//   • Enter / Esc / "Listo": vuelve a la herramienta anterior.
// Las manijas se pintan en el overlay en px de pantalla (tamaño constante).

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import type { ArtboardRect } from '../../core/engine/Artboard';
import { ARTBOARD_PRESETS } from '../../core/engine/Artboard';
import { ToolRegistry } from '../core/ToolRegistry';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'SET_TOOL_ARTBOARD': void;
    }
}

const OVERLAY_KEY = 'artboard-editor';
const HANDLE_PX = 7;
const HIT_PX = 12;
const CONTENT_PADDING = 48;

/** Manija: -1/0/1 por eje (0 = no mueve ese borde). */
interface Handle { hx: -1 | 0 | 1; hy: -1 | 0 | 1 }

const HANDLES: Handle[] = [
    { hx: -1, hy: -1 }, { hx: 0, hy: -1 }, { hx: 1, hy: -1 },
    { hx: 1, hy: 0 }, { hx: 1, hy: 1 }, { hx: 0, hy: 1 },
    { hx: -1, hy: 1 }, { hx: -1, hy: 0 },
];

type Drag =
    | { kind: 'move'; start: { x: number; y: number }; rect: ArtboardRect }
    | { kind: 'resize'; handle: Handle; start: { x: number; y: number }; rect: ArtboardRect };

export class ArtboardTool implements ITool {
    public readonly id = 'artboard';
    private ctx: ToolContext;
    private drag: Drag | null = null;
    private shift = false;
    private panel: HTMLDivElement | null = null;

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        ctx.eventBus.on('SET_TOOL_ARTBOARD', () => ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id));
        ctx.engine.artboard.onChange(() => this.syncPanel());
    }

    public isBusy() { return this.drag !== null; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = 'default';
        this.ctx.engine.showArtboard = true;
        this.ctx.engine.setOverlay(OVERLAY_KEY, (g) => this.paintHandles(g));
        window.addEventListener('keydown', this.onKeyDown);
        window.addEventListener('keyup', this.onKeyUp);
        this.showPanel();
    }

    public onDeactivate() {
        this.drag = null;
        window.removeEventListener('keydown', this.onKeyDown);
        window.removeEventListener('keyup', this.onKeyUp);
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
        this.hidePanel();
    }

    public onPointerDown(data: PointerData) {
        const world = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const rect = this.ctx.engine.artboard.rect;
        const handle = this.hitHandle(data.x, data.y);
        if (handle) {
            this.drag = { kind: 'resize', handle, start: world, rect };
        } else if (this.ctx.engine.artboard.contains(world.x, world.y)) {
            this.drag = { kind: 'move', start: world, rect };
            this.ctx.engine.container.style.cursor = 'grabbing';
        }
    }

    public onPointerMove(data: PointerData) {
        if (!this.drag) {
            this.updateHoverCursor(data);
            return;
        }
        const world = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const dx = world.x - this.drag.start.x;
        const dy = world.y - this.drag.start.y;
        const r = this.drag.rect;

        if (this.drag.kind === 'move') {
            this.ctx.engine.artboard.set({ x: Math.round(r.x + dx), y: Math.round(r.y + dy) }, false);
            return;
        }

        const { hx, hy } = this.drag.handle;
        let x0 = r.x, y0 = r.y, x1 = r.x + r.width, y1 = r.y + r.height;
        if (hx === -1) x0 += dx; else if (hx === 1) x1 += dx;
        if (hy === -1) y0 += dy; else if (hy === 1) y1 += dy;

        // Shift en esquina: conservar la proporción original
        if (this.shift && hx !== 0 && hy !== 0) {
            const aspect = r.width / r.height;
            const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
            if (w / h > aspect) {
                const nh = w / aspect;
                if (hy === -1) y0 = y1 - nh * Math.sign(y1 - y0 || 1); else y1 = y0 + nh * Math.sign(y1 - y0 || 1);
            } else {
                const nw = h * aspect;
                if (hx === -1) x0 = x1 - nw * Math.sign(x1 - x0 || 1); else x1 = x0 + nw * Math.sign(x1 - x0 || 1);
            }
        }

        this.ctx.engine.artboard.set({
            x: Math.round(Math.min(x0, x1)),
            y: Math.round(Math.min(y0, y1)),
            width: Math.abs(x1 - x0),
            height: Math.abs(y1 - y0),
        }, false);
    }

    public onPointerUp(_data: PointerData) {
        if (!this.drag) return;
        this.drag = null;
        // Persistir al soltar (no en cada movimiento)
        const ab = this.ctx.engine.artboard;
        ab.set(ab.rect, true);
        this.ctx.engine.container.style.cursor = 'default';
    }

    // ── Geometría de manijas (px de pantalla) ─────────────────────────────

    private handlePoints(): Array<{ h: Handle; x: number; y: number }> {
        const r = this.ctx.engine.artboard.rect;
        const vp = this.ctx.viewport;
        return HANDLES.map(h => {
            const wx = r.x + (h.hx + 1) / 2 * r.width;
            const wy = r.y + (h.hy + 1) / 2 * r.height;
            const s = vp.canvasToScreen(wx, wy);
            return { h, x: s.x, y: s.y };
        });
    }

    private hitHandle(sx: number, sy: number): Handle | null {
        let best: Handle | null = null;
        let bestD = HIT_PX;
        for (const p of this.handlePoints()) {
            const d = Math.hypot(p.x - sx, p.y - sy);
            if (d <= bestD) { bestD = d; best = p.h; }
        }
        return best;
    }

    private updateHoverCursor(data: PointerData) {
        const h = this.hitHandle(data.x, data.y);
        const el = this.ctx.engine.container;
        if (h) {
            el.style.cursor = h.hx === 0 ? 'ns-resize' : h.hy === 0 ? 'ew-resize'
                : h.hx === h.hy ? 'nwse-resize' : 'nesw-resize';
            return;
        }
        const w = this.ctx.viewport.screenToCanvas(data.x, data.y);
        el.style.cursor = this.ctx.engine.artboard.contains(w.x, w.y) ? 'grab' : 'default';
    }

    private paintHandles(g: CanvasRenderingContext2D) {
        const pts = this.handlePoints();
        // Marco resaltado
        const corners = [pts[0], pts[2], pts[4], pts[6]];
        g.beginPath();
        g.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) g.lineTo(corners[i].x, corners[i].y);
        g.closePath();
        g.strokeStyle = '#0a84ff';
        g.lineWidth = 1.5;
        g.stroke();

        for (const p of pts) {
            g.beginPath();
            g.rect(p.x - HANDLE_PX / 2, p.y - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
            g.fillStyle = '#ffffff';
            g.fill();
            g.strokeStyle = '#0a84ff';
            g.lineWidth = 1.5;
            g.stroke();
        }
    }

    // ── Panel de presets ──────────────────────────────────────────────────

    private showPanel(): void {
        ArtboardTool.injectStyles();
        const panel = document.createElement('div');
        panel.id = 'artboard-panel';
        const presets = ARTBOARD_PRESETS.map(p =>
            `<button class="ab-btn" data-preset="${p.id}" title="${p.label}">${p.label.split(' ')[0]}<small>${p.width}×${p.height}</small></button>`
        ).join('');
        panel.innerHTML = `
            <div class="ab-title">Artboard</div>
            <div class="ab-row">${presets}</div>
            <div class="ab-row">
                <label>W <input id="ab-w" type="number" min="16" max="16384" step="1"></label>
                <label>H <input id="ab-h" type="number" min="16" max="16384" step="1"></label>
                <button class="ab-btn" id="ab-fit" title="Encuadrar todo el contenido">Ajustar al contenido</button>
                <button class="ab-btn ab-primary" id="ab-done">Listo</button>
            </div>`;
        document.body.appendChild(panel);
        this.panel = panel;

        const ab = this.ctx.engine.artboard;
        panel.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach(btn => {
            btn.addEventListener('click', () => {
                const preset = ARTBOARD_PRESETS.find(p => p.id === btn.dataset.preset);
                if (preset) ab.applyPreset(preset);
            });
        });
        const w = panel.querySelector<HTMLInputElement>('#ab-w')!;
        const h = panel.querySelector<HTMLInputElement>('#ab-h')!;
        const apply = () => {
            const W = parseInt(w.value, 10), H = parseInt(h.value, 10);
            if (!Number.isFinite(W) || !Number.isFinite(H)) return;
            const cx = ab.x + ab.width / 2, cy = ab.y + ab.height / 2;
            ab.set({ width: W, height: H, x: Math.round(cx - W / 2), y: Math.round(cy - H / 2) });
        };
        w.addEventListener('change', apply);
        h.addEventListener('change', apply);
        panel.querySelector('#ab-fit')!.addEventListener('click', () => this.fitToContent());
        panel.querySelector('#ab-done')!.addEventListener('click', () => this.ctx.eventBus.emit('REVERT_TOOL'));
        this.syncPanel();
    }

    private syncPanel(): void {
        if (!this.panel) return;
        const ab = this.ctx.engine.artboard;
        const w = this.panel.querySelector<HTMLInputElement>('#ab-w');
        const h = this.panel.querySelector<HTMLInputElement>('#ab-h');
        if (w && document.activeElement !== w) w.value = String(ab.width);
        if (h && document.activeElement !== h) h.value = String(ab.height);
    }

    private hidePanel(): void {
        this.panel?.remove();
        this.panel = null;
    }

    private fitToContent(): void {
        const b = this.ctx.engine.getScene().worldBounds();
        if (!b) return;
        this.ctx.engine.artboard.set({
            x: Math.floor(b.minX - CONTENT_PADDING),
            y: Math.floor(b.minY - CONTENT_PADDING),
            width: Math.ceil(b.maxX - b.minX + 2 * CONTENT_PADDING),
            height: Math.ceil(b.maxY - b.minY + 2 * CONTENT_PADDING),
        });
    }

    private onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Shift') this.shift = true;
        const el = document.activeElement as HTMLElement | null;
        if (el && el.tagName === 'INPUT') return;
        if (e.key === 'Enter' || e.key === 'Escape') {
            e.preventDefault();
            this.ctx.eventBus.emit('REVERT_TOOL');
        }
    };

    private onKeyUp = (e: KeyboardEvent) => {
        if (e.key === 'Shift') this.shift = false;
    };

    private static stylesInjected = false;
    private static injectStyles(): void {
        if (this.stylesInjected) return;
        this.stylesInjected = true;
        const style = document.createElement('style');
        style.textContent = `
            #artboard-panel { position:fixed;top:68px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;gap:8px;padding:10px 12px;background:var(--surface-bar, rgba(30,30,32,0.94));border:1px solid var(--surface-bar-border, rgba(255,255,255,0.08));border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,0.25);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--text-primary, #eee);font-size:12px;max-width:calc(100vw - 32px);box-sizing:border-box; }
            #artboard-panel .ab-title { font-size:11px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;opacity:.6; }
            #artboard-panel .ab-row { display:flex;flex-wrap:wrap;gap:6px;align-items:center; }
            #artboard-panel .ab-btn { display:flex;flex-direction:column;align-items:center;gap:1px;padding:6px 10px;border:1px solid rgba(127,127,127,0.25);border-radius:8px;background:transparent;color:inherit;font-size:12px;cursor:pointer; }
            #artboard-panel .ab-btn small { font-size:10px;opacity:.55; }
            #artboard-panel .ab-btn:hover { background:rgba(127,127,127,0.15); }
            #artboard-panel .ab-primary { background:#0a84ff;border-color:#0a84ff;color:#fff; }
            #artboard-panel label { display:flex;align-items:center;gap:4px;opacity:.85; }
            #artboard-panel input { width:64px;padding:5px 6px;border-radius:6px;border:1px solid rgba(127,127,127,0.3);background:transparent;color:inherit;font-size:12px; }`;
        document.head.appendChild(style);
    }
}

ToolRegistry.register({ id: 'artboard', factory: (ctx) => new ArtboardTool(ctx), downShortcut: 'a', isSticky: false });
