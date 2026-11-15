// src/tools/interaction/EyedropperTool.ts
//
// Cuentagotas custom. NO usa window.EyeDropper (falla en Linux/Wayland):
// lee el framebuffer WebGL con gl.readPixels tras componer fondo + capas.
//
//   • Lupa en el overlay: parche de 11×11 px de dispositivo ampliado, con el
//     píxel central marcado y un anillo con el color actual vs. el muestreado.
//   • Click/tap: aplica el color (APPLY_COLOR + SET_COLOR) y vuelve a la
//     herramienta anterior (REVERT_TOOL).
//   • Esc: cancela.

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import { ToolRegistry } from '../core/ToolRegistry';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'SET_TOOL_EYEDROPPER': void;
        'REVERT_TOOL': void;
    }
}

const OVERLAY_KEY = 'eyedropper';
const PATCH_R = 5;
const CELL = 9;           // px CSS por píxel ampliado
const LOUPE_OFFSET = 70;  // separación de la lupa respecto al cursor

export class EyedropperTool implements ITool {
    public readonly id = 'eyedropper';
    private ctx: ToolContext;
    private cursor: { x: number; y: number } | null = null;
    private sampled: string | null = null;
    private patch: { size: number; pixels: Uint8Array } | null = null;
    private pressing = false;
    private scratch: HTMLCanvasElement = document.createElement('canvas');

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        ctx.eventBus.on('SET_TOOL_EYEDROPPER', () => ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id));
    }

    public isBusy() { return this.pressing; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = 'crosshair';
        this.ctx.engine.setOverlay(OVERLAY_KEY, (g) => this.paintLoupe(g));
        window.addEventListener('keydown', this.onKey);
    }

    public onDeactivate() {
        window.removeEventListener('keydown', this.onKey);
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
        this.cursor = null;
        this.patch = null;
        this.pressing = false;
    }

    public onPointerDown(data: PointerData) {
        this.pressing = true;
        this.sample(data);
    }

    public onPointerMove(data: PointerData) {
        this.sample(data);
    }

    public onPointerUp(data: PointerData) {
        if (!this.pressing) return;
        this.pressing = false;
        this.sample(data);
        if (this.sampled) {
            this.ctx.eventBus.emit('APPLY_COLOR', this.sampled);
            this.ctx.eventBus.emit('SET_COLOR', this.sampled);
        }
        this.ctx.eventBus.emit('REVERT_TOOL');
    }

    private sample(data: PointerData) {
        this.cursor = { x: data.x, y: data.y };
        this.patch = this.ctx.engine.pickPatch(data.x, data.y, PATCH_R);
        const i = (PATCH_R * this.patch.size + PATCH_R) * 4;
        const p = this.patch.pixels;
        this.sampled = '#' + [p[i], p[i + 1], p[i + 2]].map(v => v.toString(16).padStart(2, '0')).join('');
        this.ctx.engine.requestRender();
    }

    private paintLoupe(g: CanvasRenderingContext2D) {
        if (!this.cursor || !this.patch) return;
        const { size, pixels } = this.patch;
        const D = size * CELL;

        // Posición: arriba-derecha del cursor, reubicada si se sale de la vista
        const vw = g.canvas.clientWidth || window.innerWidth;
        let lx = this.cursor.x + LOUPE_OFFSET - D / 2;
        let ly = this.cursor.y - LOUPE_OFFSET - D;
        if (lx + D > vw - 8) lx = this.cursor.x - LOUPE_OFFSET - D / 2;
        if (ly < 8) ly = this.cursor.y + LOUPE_OFFSET;
        const cx = lx + D / 2, cy = ly + D / 2;

        // Parche → canvas temporal → ampliado sin suavizado
        if (this.scratch.width !== size) { this.scratch.width = size; this.scratch.height = size; }
        const sctx = this.scratch.getContext('2d')!;
        sctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), size, size), 0, 0);

        g.save();
        g.beginPath();
        g.arc(cx, cy, D / 2, 0, Math.PI * 2);
        g.clip();
        g.imageSmoothingEnabled = false;
        g.drawImage(this.scratch, lx, ly, D, D);
        // Cuadrícula sutil
        g.strokeStyle = 'rgba(0,0,0,0.08)';
        g.lineWidth = 1;
        for (let k = 1; k < size; k++) {
            g.beginPath(); g.moveTo(lx + k * CELL, ly); g.lineTo(lx + k * CELL, ly + D); g.stroke();
            g.beginPath(); g.moveTo(lx, ly + k * CELL); g.lineTo(lx + D, ly + k * CELL); g.stroke();
        }
        g.restore();

        // Píxel central
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.strokeRect(lx + PATCH_R * CELL, ly + PATCH_R * CELL, CELL, CELL);
        g.strokeStyle = '#000';
        g.lineWidth = 1;
        g.strokeRect(lx + PATCH_R * CELL - 1.5, ly + PATCH_R * CELL - 1.5, CELL + 3, CELL + 3);

        // Anillo: mitad superior = muestreado, mitad inferior = color actual
        const R = D / 2 + 9;
        g.lineWidth = 12;
        g.beginPath(); g.arc(cx, cy, R - 6, Math.PI, 0);
        g.strokeStyle = this.sampled ?? '#000'; g.stroke();
        g.beginPath(); g.arc(cx, cy, R - 6, 0, Math.PI);
        g.strokeStyle = this.ctx.activeBrush.color; g.stroke();
        g.lineWidth = 1;
        g.strokeStyle = 'rgba(0,0,0,0.25)';
        g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(cx, cy, D / 2, 0, Math.PI * 2); g.stroke();

        // Valor hex
        if (this.sampled) {
            g.font = '600 11px system-ui, sans-serif';
            g.textAlign = 'center';
            const label = this.sampled.toUpperCase();
            const tw = g.measureText(label).width + 12;
            g.fillStyle = 'rgba(20,20,20,0.85)';
            g.beginPath();
            g.roundRect(cx - tw / 2, cy + R + 6, tw, 18, 9);
            g.fill();
            g.fillStyle = '#fff';
            g.fillText(label, cx, cy + R + 19);
        }
    }

    private onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            this.ctx.eventBus.emit('REVERT_TOOL');
        }
    };
}

ToolRegistry.register({ id: 'eyedropper', factory: (ctx) => new EyedropperTool(ctx), downShortcut: 'i', isSticky: false });
