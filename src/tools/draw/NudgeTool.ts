// src/tools/draw/NudgeTool.ts
//
// Empuje / Nudge vectorial — inspirado en NudgeModel / NudgePreviewer /
// NudgeSettings de TopHatch.Concepts.Core.
//
// Concepto: un "pincel de deformación" circular que arrastra los PUNTOS de los
// trazos bajo el cursor. No pinta: modifica la geometría vectorial.
//
//   • Radio R en px de pantalla (constante a cualquier zoom), ajustable con [ / ].
//   • Peso suave por punto:  w = (1 − (d/R)²)²   para d < R   (0 fuera).
//   • Subdivisión adaptativa de los segmentos dentro de R + relajación
//     laplaciana local → deformación orgánica sin picos rectos.
//   • El delta del puntero se lleva al espacio LOCAL de cada trazo con la parte
//     lineal de la inversa de su matriz (TRANSFORM/DUPLICATE), así un trazo
//     rotado o escalado se deforma en la dirección que ve el usuario.
//   • Preview: escena derivada con overrides temporales (re-rasterización GPU
//     sólo de la capa activa), equivalente a NudgePreviewer.
//   • Commit: UN evento NUDGE con los puntos deformados codificados con
//     BinarySerializer (formato intacto). Undo/Redo es declarativo vía
//     dataOverrides en computeTimelineState.

import type { ITool, ToolContext } from '../core/ITool';
import type { PointerData } from '../../input/InputManager';
import type { SceneItem } from '../../core/render/gpu/Scene';
import type { StrokePoint } from '../../core/io/BinarySerializer';
import type { NudgePayload } from '../../history/TimelineTypes';
import type { Mat2D } from '../../core/math/Mat2D';
import { Scene } from '../../core/render/gpu/Scene';
import { BinarySerializer } from '../../core/io/BinarySerializer';
import { BBoxUtils } from '../../core/math/BoundingBox';
import { Mat2DUtils } from '../../core/math/Mat2D';
import { ToolRegistry } from '../core/ToolRegistry';

declare module '../../input/EventBus' {
    interface AppEventMap {
        'SET_TOOL_NUDGE': void;
        'NUDGE_RADIUS_CHANGED': number;
    }
}

const OVERLAY_KEY = 'nudge';
const MIN_RADIUS = 10;
const MAX_RADIUS = 400;

interface Target {
    item: SceneItem;
    points: StrokePoint[];
    /** Parte lineal de la inversa de la matriz del ítem (mundo → local). */
    invLinear: [number, number, number, number];
    inv: Mat2D | null;
    localScale: number;
    touched: boolean;
}

export class NudgeTool implements ITool {
    public readonly id = 'nudge';
    private ctx: ToolContext;

    private radiusPx = 60;
    private active = false;
    private cursor: { x: number; y: number } | null = null;
    private lastWorld = { x: 0, y: 0 };
    private baseScene: Scene | null = null;
    private targets = new Map<string, Target>();
    private previewGen = 0;
    private previewQueued = false;

    constructor(ctx: ToolContext) {
        this.ctx = ctx;
        ctx.eventBus.on('SET_TOOL_NUDGE', () => ctx.eventBus.emit('REQUEST_TOOL_SWITCH', this.id));
    }

    public isBusy() { return this.active; }

    public onActivate() {
        this.ctx.engine.container.style.cursor = 'none';
        this.ctx.engine.setOverlay(OVERLAY_KEY, (g) => this.paintCursor(g));
        window.addEventListener('keydown', this.onKey);
    }

    public onDeactivate() {
        window.removeEventListener('keydown', this.onKey);
        if (this.active) void this.commit();
        this.cursor = null;
        this.ctx.engine.setOverlay(OVERLAY_KEY, null);
    }

    public onPointerDown(data: PointerData) {
        const state = this.ctx.history.getState();
        const ls = state.layersState.get(state.derivedActiveLayerIndex);
        if (ls?.locked || ls?.visible === false) {
            console.info('🔒 Capa bloqueada u oculta. Empuje ignorado.');
            return;
        }
        this.active = true;
        this.targets.clear();
        this.baseScene = this.ctx.engine.getScene();
        this.lastWorld = this.ctx.viewport.screenToCanvas(data.x, data.y);
        this.track(data);
    }

    public onPointerMove(data: PointerData) {
        this.track(data);
        if (!this.active) return;

        const world = this.ctx.viewport.screenToCanvas(data.x, data.y);
        const dx = world.x - this.lastWorld.x;
        const dy = world.y - this.lastWorld.y;
        if (dx === 0 && dy === 0) return;

        // El pincel se aplica en la posición previa (lo que está bajo el cursor
        // se arrastra con él), con un radio en unidades de mundo.
        const R = this.radiusPx / this.ctx.viewport.zoom;
        this.deform(this.lastWorld.x, this.lastWorld.y, dx, dy, R);
        this.lastWorld = world;
        this.schedulePreview();
    }

    public async onPointerUp(_data: PointerData) {
        if (!this.active) return;
        await this.commit();
    }

    // ── Deformación ───────────────────────────────────────────────────────

    private deform(cx: number, cy: number, dx: number, dy: number, R: number): void {
        const scene = this.baseScene;
        if (!scene) return;
        const layer = this.ctx.history.getState().derivedActiveLayerIndex;
        const region = { minX: cx - R, minY: cy - R, maxX: cx + R, maxY: cy + R };

        for (const item of scene.queryLayer(layer, region)) {
            if (item.kind !== 'stroke') continue;
            const target = this.targets.get(item.id) ?? this.createTarget(item);
            if (!target) continue;

            // Centro, delta y radio en el espacio local del trazo
            const c = target.inv ? Mat2DUtils.apply(target.inv, cx, cy) : { x: cx, y: cy };
            const [a, b, cc, d] = target.invLinear;
            const ldx = a * dx + cc * dy;
            const ldy = b * dx + d * dy;
            const lR = R / target.localScale;
            const lR2 = lR * lR;

            // 1) Subdivisión adaptativa (NudgeSliceRenderer/SliceState de Concepts:
            //    se "rebana" el tramo del trazo bajo el pincel con resolución
            //    proporcional al radio) → la deformación sigue una curva, no
            //    una poligonal de vértices espaciados.
            const maxSeg = Math.max(lR / 7, 0.35);
            const refined = subdivideNear(target.points, c.x, c.y, lR * 1.25, maxSeg);
            if (refined) { target.points = refined; target.touched = true; }

            // 2) Desplazamiento con caída suave w = (1 − d²/R²)²
            const pts = target.points;
            const weights = new Float32Array(pts.length);
            let any = false;
            for (let i = 0; i < pts.length; i++) {
                const p = pts[i];
                const ox = p.x - c.x, oy = p.y - c.y;
                const d2 = ox * ox + oy * oy;
                if (d2 >= lR2) continue;
                const k = 1 - d2 / lR2;
                const w = k * k;
                weights[i] = w;
                p.x += ldx * w;
                p.y += ldy * w;
                any = true;
            }
            if (!any) continue;
            target.touched = true;

            // 3) Relajación laplaciana local ponderada por la caída y por la
            //    magnitud del movimiento: elimina picos rectos sin aplanar el
            //    trazo cuando el pincel apenas se mueve. Extremos fijos.
            const motion = Math.min(1, Math.hypot(ldx, ldy) / (lR * 0.15));
            const lambda = 0.45 * motion;
            if (lambda > 0.01) {
                for (let pass = 0; pass < 2; pass++) {
                    let px = pts[0].x, py = pts[0].y;
                    for (let i = 1; i < pts.length - 1; i++) {
                        const p = pts[i];
                        const cx0 = p.x, cy0 = p.y;
                        const w = weights[i];
                        if (w > 0) {
                            const s = lambda * w;
                            const n = pts[i + 1];
                            p.x += s * ((px + n.x) * 0.5 - p.x);
                            p.y += s * ((py + n.y) * 0.5 - p.y);
                        }
                        px = cx0; py = cy0;
                    }
                }
            }
        }
    }

    private createTarget(item: SceneItem): Target | null {
        const data = item.dataOverride ?? item.event.data;
        if (!data) {
            // Datos aún en IndexedDB: se cargan para el siguiente movimiento
            void this.ctx.rebuilder.loadMissing([item.id], false);
            return null;
        }
        const inv = item.matrix ? Mat2DUtils.invert(item.matrix) : null;
        const target: Target = {
            item,
            points: BinarySerializer.decode(data).map(p => ({ ...p })),
            invLinear: inv ? [inv[0], inv[1], inv[2], inv[3]] : [1, 0, 0, 1],
            inv,
            localScale: item.matrix ? Mat2DUtils.scaleOf(item.matrix) : 1,
            touched: false,
        };
        this.targets.set(item.id, target);
        return target;
    }

    // ── Preview (NudgePreviewer) ──────────────────────────────────────────

    private schedulePreview(): void {
        if (this.previewQueued) return;
        this.previewQueued = true;
        requestAnimationFrame(() => {
            this.previewQueued = false;
            if (this.active) this.applyPreview();
        });
    }

    private applyPreview(): void {
        const base = this.baseScene;
        if (!base) return;
        const gen = ++this.previewGen;
        const items = base.items.map(item => {
            const t = this.targets.get(item.id);
            if (!t || !t.touched) return item;
            const localBBox = BBoxUtils.computeFromPoints(t.points, item.event.size);
            const replaced: SceneItem = {
                ...item,
                dataOverride: BinarySerializer.encode(t.points),
                geometryKey: `${item.id}@nudge-live-${gen}`,
                localBBox,
                worldBBox: Mat2DUtils.transformBBox(localBBox, item.matrix),
            };
            return replaced;
        });
        this.ctx.engine.setScene(new Scene(items, base.layers, base.background));
    }

    // ── Commit ────────────────────────────────────────────────────────────

    private async commit(): Promise<void> {
        this.active = false;
        const payloads: NudgePayload[] = [];
        for (const t of this.targets.values()) {
            if (!t.touched) continue;
            payloads.push({
                id: t.item.id,
                data: BinarySerializer.encode(t.points),
                bbox: BBoxUtils.computeFromPoints(t.points, t.item.event.size),
            });
        }
        this.targets.clear();
        this.baseScene = null;

        if (payloads.length === 0) return;

        const layer = this.ctx.history.getState().derivedActiveLayerIndex;
        const event = this.ctx.history.commitNudge(payloads, layer);
        this.ctx.rebuilder.syncSceneNow();
        await this.ctx.storage.saveEvent(event);
        event.isSaved = true;
        this.ctx.history.enforceRamLimit();
    }

    // ── Cursor / ajustes ──────────────────────────────────────────────────

    private track(data: PointerData) {
        this.cursor = { x: data.x, y: data.y };
        this.ctx.engine.requestRender();
    }

    private paintCursor(g: CanvasRenderingContext2D) {
        if (!this.cursor) return;
        const { x, y } = this.cursor;
        g.beginPath();
        g.arc(x, y, this.radiusPx, 0, Math.PI * 2);
        g.fillStyle = this.active ? 'rgba(0,168,255,0.08)' : 'rgba(0,168,255,0.04)';
        g.fill();
        g.strokeStyle = 'rgba(0,168,255,0.85)';
        g.lineWidth = 1.5;
        g.stroke();
        // Anillo interior: zona de peso ≥ 50 %  ((1−r²)² = 0.5 → r ≈ 0.541 R)
        g.beginPath();
        g.arc(x, y, this.radiusPx * 0.541, 0, Math.PI * 2);
        g.setLineDash([3, 4]);
        g.strokeStyle = 'rgba(0,168,255,0.5)';
        g.lineWidth = 1;
        g.stroke();
        g.setLineDash([]);
    }

    private onKey = (e: KeyboardEvent) => {
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
        if (e.key !== '[' && e.key !== ']') return;
        const f = e.key === ']' ? 1.15 : 1 / 1.15;
        this.radiusPx = Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, this.radiusPx * f));
        this.ctx.eventBus.emit('NUDGE_RADIUS_CHANGED', this.radiusPx);
        this.ctx.engine.requestRender();
    };
}

/** Límite de seguridad de puntos por trazo tras subdividir. */
const MAX_POINTS = 20000;

/**
 * Inserta puntos en los segmentos que intersectan el círculo (cx,cy,r) cuya
 * longitud supere `maxSeg`. Interpola presión y tiempo (t entero no
 * decreciente → compatible con el VarInt sin signo del BinarySerializer).
 * Devuelve null si no hizo falta subdividir.
 */
export function subdivideNear(src: StrokePoint[], cx: number, cy: number, r: number, maxSeg: number): StrokePoint[] | null {
    if (src.length < 2 || src.length >= MAX_POINTS) return null;
    const r2 = r * r;
    let out: StrokePoint[] | null = null;
    for (let i = 0; i < src.length - 1; i++) {
        const a = src[i], b = src[i + 1];
        if (out) out.push(a);
        const ex = b.x - a.x, ey = b.y - a.y;
        const len2 = ex * ex + ey * ey;
        if (len2 <= maxSeg * maxSeg) continue;
        // distancia del centro al segmento
        let u = ((cx - a.x) * ex + (cy - a.y) * ey) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const qx = a.x + ex * u - cx, qy = a.y + ey * u - cy;
        if (qx * qx + qy * qy >= r2) continue;
        if (!out) out = src.slice(0, i + 1);
        const n = Math.min(64, Math.ceil(Math.sqrt(len2) / maxSeg));
        for (let k = 1; k < n; k++) {
            const f = k / n;
            out.push({
                x: a.x + ex * f,
                y: a.y + ey * f,
                pressure: a.pressure + (b.pressure - a.pressure) * f,
                t: Math.max(a.t, Math.round(a.t + (b.t - a.t) * f)),
            });
        }
    }
    if (!out) return null;
    out.push(src[src.length - 1]);
    return out;
}

ToolRegistry.register({ id: 'nudge', factory: (ctx) => new NudgeTool(ctx), downShortcut: 'n', isSticky: true });
