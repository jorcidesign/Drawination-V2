// src/core/camera/ViewportManager.ts

import type { EventBus } from '../../input/EventBus';
import type { Mat2D } from '../math/Mat2D';
import type { BoundingBox } from '../math/BoundingBox';

// V1 (Infinite Canvas): el viewport ya no aplica un CSS transform sobre bitmaps
// fijos. Es una cámara 2D pura (x, y, zoom, angle, scaleX) cuya matriz
// mundo → pantalla se inyecta directamente en los shaders WebGL2.
// La semántica de x/y/zoom/angle es idéntica a la versión CSS:
//   screen = translate(x, y) · scale(zoom·scaleX, zoom) · rotate(angle) · world
export interface FitRect { x: number; y: number; width: number; height: number }

export class ViewportManager {
    public x: number = 0;
    public y: number = 0;
    public zoom: number = 1;
    public angle: number = 0;
    public scaleX: number = 1;

    private eventBus: EventBus | null = null;
    private listeners: Array<() => void> = [];

    private readonly MIN_ZOOM = 0.1;
    private readonly MAX_ZOOM = 30.0;

    private readonly UI_TOP = 56;
    private readonly UI_LEFT = 60;
    private readonly UI_RIGHT = 0;
    private readonly UI_BOTTOM = 48;
    private readonly PADDING = 32;

    private _userHasNavigated = false;
    private _fitRect: FitRect = { x: 0, y: 0, width: 1180, height: 1180 };
    private _resizeHandler: () => void;

    constructor() {

        let resizeTimer: ReturnType<typeof setTimeout>;
        this._resizeHandler = () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => this._onWindowResize(), 60);
        };
        window.addEventListener('resize', this._resizeHandler);
    }

    public setEventBus(bus: EventBus): void {
        this.eventBus = bus;
    }

    /** Suscribe un listener a cualquier cambio de cámara (pan/zoom/rotación/resize). */
    public onChange(listener: () => void): void {
        this.listeners.push(listener);
    }

    /** Matriz mundo → pantalla (px CSS) en formato [a, b, c, d, e, f]. */
    public getWorldToScreen(): Mat2D {
        const rad = this.angle * Math.PI / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const sx = this.zoom * this.scaleX;
        const sy = this.zoom;
        return [sx * cos, sy * sin, -sx * sin, sy * cos, this.x, this.y];
    }

    public canvasToScreen(worldX: number, worldY: number): { x: number; y: number } {
        const m = this.getWorldToScreen();
        return { x: m[0] * worldX + m[2] * worldY + m[4], y: m[1] * worldX + m[3] * worldY + m[5] };
    }

    /** AABB en mundo de la región visible (para viewport culling). */
    public getVisibleWorldBounds(screenW = window.innerWidth, screenH = window.innerHeight): BoundingBox {
        const pts = [
            this.screenToCanvas(0, 0), this.screenToCanvas(screenW, 0),
            this.screenToCanvas(0, screenH), this.screenToCanvas(screenW, screenH),
        ];
        return {
            minX: Math.min(...pts.map(p => p.x)), minY: Math.min(...pts.map(p => p.y)),
            maxX: Math.max(...pts.map(p => p.x)), maxY: Math.max(...pts.map(p => p.y)),
        };
    }

    // ── Navegación manual ─────────────────────────────────────────────────

    public pan(dx: number, dy: number) {
        this.x += dx;
        this.y += dy;
        this._userHasNavigated = true;
        this.applyTransform();
        this._emitChanged();
    }

    public screenToCanvas(screenX: number, screenY: number) {
        const sx = (screenX - this.x) / (this.zoom * this.scaleX);
        const sy = (screenY - this.y) / this.zoom;
        const rad = this.angle * Math.PI / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        return {
            x: sx * cos + sy * sin,
            y: -sx * sin + sy * cos,
        };
    }

    public zoomBy(scaleFactor: number, screenX: number, screenY: number) {
        const oldZoom = this.zoom;
        let newZoom = this.zoom * scaleFactor;
        newZoom = Math.max(this.MIN_ZOOM, Math.min(this.MAX_ZOOM, newZoom));
        if (newZoom === oldZoom) return;

        const canvasPt = this.screenToCanvas(screenX, screenY);
        this.zoom = newZoom;

        const rad = this.angle * Math.PI / 180;
        const rx = canvasPt.x * Math.cos(rad) - canvasPt.y * Math.sin(rad);
        const ry = canvasPt.x * Math.sin(rad) + canvasPt.y * Math.cos(rad);

        this.x = screenX - (rx * this.zoom * this.scaleX);
        this.y = screenY - (ry * this.zoom);

        this._userHasNavigated = true;
        this.applyTransform();
        this._emitChanged();
    }

    // Zoom absoluto con centrado — usado por el menú de zoom de la UI.
    // Setea el zoom deseado y luego calcula x/y para centrar en ese zoom.
    // _centerXY() NUNCA toca this.zoom — esa es la regla fija.
    public setZoom(targetZoom: number): void {
        this.zoom = Math.max(this.MIN_ZOOM, Math.min(this.MAX_ZOOM, targetZoom));
        this.angle = 0;
        this.scaleX = 1;
        this._userHasNavigated = false;
        this._centerXY(this._fitRect);
        this.applyTransform();
        this._emitChanged();
    }

    public setAngle(newAngle: number, pivotScreenX: number, pivotScreenY: number) {
        const canvasPt = this.screenToCanvas(pivotScreenX, pivotScreenY);

        this.angle = newAngle % 360;
        if (this.angle < 0) this.angle += 360;

        const rad = this.angle * Math.PI / 180;
        const rx = canvasPt.x * Math.cos(rad) - canvasPt.y * Math.sin(rad);
        const ry = canvasPt.x * Math.sin(rad) + canvasPt.y * Math.cos(rad);

        this.x = pivotScreenX - (rx * this.zoom * this.scaleX);
        this.y = pivotScreenY - (ry * this.zoom);

        this._userHasNavigated = true;
        this.applyTransform();
        this._emitChanged();
    }

    // Ángulo absoluto con pivote en centro de pantalla — usado por el menú de rotación.
    public setAngleAbsolute(degrees: number): void {
        const pivotX = window.innerWidth / 2;
        const pivotY = window.innerHeight / 2;
        this.setAngle(degrees, pivotX, pivotY);
    }

    public flipHorizontal(pivotScreenX: number, pivotScreenY: number) {
        const canvasPt = this.screenToCanvas(pivotScreenX, pivotScreenY);

        this.scaleX *= -1;

        const rad = this.angle * Math.PI / 180;
        const rx = canvasPt.x * Math.cos(rad) - canvasPt.y * Math.sin(rad);
        const ry = canvasPt.x * Math.sin(rad) + canvasPt.y * Math.cos(rad);

        this.x = pivotScreenX - (rx * this.zoom * this.scaleX);
        this.y = pivotScreenY - (ry * this.zoom);

        this._userHasNavigated = true;
        this.applyTransform();
        this._emitChanged();
    }

    // ── Reset completo (nuevo proyecto / arranque) ────────────────────────
    // Calcula el zoom fit y centra. Resetea el flag de navegación.
    public reset(canvasWidth: number, canvasHeight: number): void {
        this.fitRect({ x: 0, y: 0, width: canvasWidth, height: canvasHeight });
    }

    /** Encuadra un rectángulo del mundo (p.ej. el Artboard flotante). */
    public fitRect(rect: FitRect): void {
        this._fitRect = { ...rect };
        const canvasWidth = rect.width;
        const canvasHeight = rect.height;
        this._userHasNavigated = false;
        this.angle = 0;
        this.scaleX = 1;

        // Calcular zoom fit aquí — reset sí calcula zoom, setZoom no
        const availW = window.innerWidth - this.UI_LEFT - this.UI_RIGHT - this.PADDING * 2;
        const availH = window.innerHeight - this.UI_TOP - this.UI_BOTTOM - this.PADDING * 2;
        this.zoom = Math.max(this.MIN_ZOOM, Math.min(1, availW / canvasWidth, availH / canvasHeight));

        this._centerXY(this._fitRect);
        this.applyTransform();
        this._emitChanged();
    }

    // ── Resize reactivo ───────────────────────────────────────────────────
    private _onWindowResize(): void {
        if (!this._userHasNavigated) {
            // Posición neutral — recalcular zoom fit y re-centrar
            this.fitRect(this._fitRect);
            return;
        }

        // Posición de trabajo — anclar el punto central visible
        const newCenterX = window.innerWidth / 2;
        const newCenterY = window.innerHeight / 2;

        const anchorCanvas = this.screenToCanvas(newCenterX, newCenterY);

        const rad = this.angle * Math.PI / 180;
        const rx = anchorCanvas.x * Math.cos(rad) - anchorCanvas.y * Math.sin(rad);
        const ry = anchorCanvas.x * Math.sin(rad) + anchorCanvas.y * Math.cos(rad);

        this.x = Math.round(newCenterX - rx * this.zoom * this.scaleX);
        this.y = Math.round(newCenterY - ry * this.zoom);

        this.applyTransform();
        this._emitChanged();
    }

    // ── Centrar x/y dado el zoom actual ──────────────────────────────────
    // CONTRATO: nunca modifica this.zoom. Solo calcula x/y.
    // (angle = 0 y scaleX = 1 en todos los llamadores)
    private _centerXY(rect: FitRect): void {
        const availW = window.innerWidth - this.UI_LEFT - this.UI_RIGHT - this.PADDING * 2;
        const availH = window.innerHeight - this.UI_TOP - this.UI_BOTTOM - this.PADDING * 2;
        const centerX = this.UI_LEFT + this.PADDING + availW / 2;
        const centerY = this.UI_TOP + this.PADDING + availH / 2;

        this.x = Math.round(centerX - (rect.x + rect.width / 2) * this.zoom);
        this.y = Math.round(centerY - (rect.y + rect.height / 2) * this.zoom);
    }

    private _emitChanged(): void {
        this.eventBus?.emit('VIEWPORT_CHANGED', {
            zoom: this.zoom,
            angle: this.angle,
        });
    }

    /** Notifica a los suscriptores (el motor WebGL re-renderiza con la nueva matriz). */
    public applyTransform() {
        for (const l of this.listeners) l();
    }

    public destroy(): void {
        window.removeEventListener('resize', this._resizeHandler);
    }
}