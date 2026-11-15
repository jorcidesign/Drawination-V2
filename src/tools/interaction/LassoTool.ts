// src/tools/interaction/LassoTool.ts
//
// Lazo de selección. El contorno se dibuja en el overlay 2D (espacio pantalla)
// y la prueba de pertenencia usa la escena GPU: trazos (con datos NUDGE
// efectivos) e imágenes (esquinas del rectángulo transformado).

import type { ITool, ToolContext } from '../core/ITool';
import type { BasePoint, PointerData } from '../../input/InputManager';
import type { SceneItem } from '../../core/render/gpu/Scene';
import { Geometry } from '../../core/math/Geometry';
import { BinarySerializer } from '../../core/io/BinarySerializer';
import { Mat2DUtils } from '../../core/math/Mat2D';
import { ToolRegistry } from '../core/ToolRegistry';
import { DiagnosticsService } from '../../history/DiagnosticsService';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'TOGGLE_LASSO_MODE': 'partial' | 'total';
    }
}

const OVERLAY_KEY = 'lasso';

export class LassoTool implements ITool {
    public readonly id = 'lasso';
    private ctx: ToolContext;
    private mode: 'idle' | 'drawing' = 'idle';
    private polygon: BasePoint[] = [];
    private selectionMode: 'partial' | 'total' = 'partial';

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        this.ctx.eventBus.on('TOGGLE_LASSO_MODE', (mode) => {
            this.selectionMode = mode;
        });
    }

    public isBusy() { return this.mode === 'drawing'; }

    public onActivate() {
        this.mode = 'idle';
        this.polygon = [];
        this.ctx.selection.clear();
        this.ctx.engine.container.style.cursor = 'crosshair';
    }

    public onDeactivate() {
        this.mode = 'idle';
        this.polygon = [];
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
    }

    public onPointerDown(data: PointerData) {
        this.mode = 'drawing';
        this.polygon = [];
        this.ctx.selection.clear();

        const canvasPos = this.ctx.viewport.screenToCanvas(data.x, data.y);
        this.polygon.push({ x: canvasPos.x, y: canvasPos.y, pressure: 1 });
        this.ctx.engine.setOverlay(OVERLAY_KEY, (g) => this.paintOutline(g));
    }

    public onPointerMove(data: PointerData) {
        if (this.mode !== 'drawing') return;
        const canvasPos = this.ctx.viewport.screenToCanvas(data.x, data.y);
        this.polygon.push({ x: canvasPos.x, y: canvasPos.y, pressure: 1 });
        this.ctx.engine.requestRender();
    }

    public async onPointerUp(_data: PointerData) {
        if (this.mode !== 'drawing') return;
        this.mode = 'idle';
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);

        await this.findSelectedItems();
        DiagnosticsService.logSelection(this.ctx.selection.selectedIds.size);

        if (this.ctx.selection.hasSelection()) {
            this.ctx.eventBus.emit('REQUEST_TOOL_SWITCH', 'transform-handle');
        }
    }

    /** Contorno en px CSS: grosor y guiones constantes con cualquier zoom. */
    private paintOutline(g: CanvasRenderingContext2D) {
        if (this.polygon.length < 2) return;
        const vp = this.ctx.viewport;
        g.beginPath();
        for (let i = 0; i < this.polygon.length; i++) {
            const s = vp.canvasToScreen(this.polygon[i].x, this.polygon[i].y);
            if (i === 0) g.moveTo(s.x, s.y); else g.lineTo(s.x, s.y);
        }
        g.closePath();
        g.fillStyle = 'rgba(0, 168, 255, 0.1)';
        g.fill();
        g.strokeStyle = '#00a8ff';
        g.lineWidth = 1.5;
        g.setLineDash([5, 5]);
        g.stroke();
    }

    private async findSelectedItems() {
        if (this.polygon.length < 3) return;

        const state = this.ctx.history.getState();
        const activeLayer = state.derivedActiveLayerIndex;
        if (state.layersState.get(activeLayer)?.locked) {
            console.info('🔒 Capa bloqueada. Selección con lazo ignorada.');
            return;
        }

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pt of this.polygon) {
            if (pt.x < minX) minX = pt.x; if (pt.y < minY) minY = pt.y;
            if (pt.x > maxX) maxX = pt.x; if (pt.y > maxY) maxY = pt.y;
        }

        const scene = this.ctx.engine.getScene();
        const candidates = scene.queryLayer(activeLayer, { minX, minY, maxX, maxY });

        // Datos binarios de los trazos candidatos (carga diferida desde IndexedDB)
        const needData = candidates.filter(it => it.kind === 'stroke' && !it.dataOverride && !it.event.data);
        if (needData.length > 0) await this.ctx.rebuilder.loadMissing(needData.map(it => it.id), false);

        const foundIds = new Set<string>();
        for (const item of candidates) {
            const pts = this.itemPoints(item);
            if (pts.length === 0) continue;

            let hit: boolean;
            if (this.selectionMode === 'partial') {
                hit = false;
                for (let i = 0; i < pts.length; i += 2) {
                    if (Geometry.isPointInPolygon(pts[i], pts[i + 1], this.polygon)) { hit = true; break; }
                }
            } else {
                hit = true;
                for (let i = 0; i < pts.length; i += 2) {
                    if (!Geometry.isPointInPolygon(pts[i], pts[i + 1], this.polygon)) { hit = false; break; }
                }
            }
            if (hit) foundIds.add(item.id);
        }

        if (foundIds.size > 0) {
            const bbox = this.ctx.history.getBboxForIds(Array.from(foundIds));
            if (bbox) this.ctx.selection.setSelection(foundIds, bbox);
        }
    }

    /** Puntos de prueba en coordenadas de mundo, como [x0,y0,x1,y1,...]. */
    private itemPoints(item: SceneItem): number[] {
        const m = item.matrix;
        const out: number[] = [];
        const push = (x: number, y: number) => {
            if (m) { const p = Mat2DUtils.apply(m, x, y); out.push(p.x, p.y); }
            else out.push(x, y);
        };

        if (item.kind === 'image') {
            const b = item.localBBox;
            push(b.minX, b.minY); push(b.maxX, b.minY);
            push(b.maxX, b.maxY); push(b.minX, b.maxY);
            // Parcial: también el centro (lazo dentro de una imagen grande)
            if (this.selectionMode === 'partial') push((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
            return out;
        }

        const data = item.dataOverride ?? item.event.data;
        if (!data) return out;
        for (const pt of BinarySerializer.decode(data)) push(pt.x, pt.y);
        return out;
    }
}

ToolRegistry.register({ id: 'lasso', factory: (ctx) => new LassoTool(ctx), downShortcut: 'l', isSticky: true });
