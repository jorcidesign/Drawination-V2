// src/core/render/BrushEngine.ts
//
// Orquesta perfiles + renderers. El muestreo por longitud de arco (leftoverDistance),
// el suavizado de presión y el estado por herramienta se conservan 1:1 respecto a la
// versión Canvas2D; lo único que cambia es el destino: un StampSink (geometría GPU).

import type { BasePoint } from '../../input/InputManager';
import type { StrokePoint } from '../io/BinarySerializer';
import type { IBrushProfile } from './profiles/IBrushProfile';
import type { IBrushRenderer } from './renderers/IBrushRenderer';
import type { StampSink } from './gpu/StampSink';
import { NULL_SINK } from './gpu/StampSink';
import { StrokeGeometry } from './gpu/StrokeGeometry';

import { BasicRenderer } from './renderers/BasicRenderer';
import { FillRenderer } from './renderers/FillRenderer';
import { PaintRenderer } from './renderers/PaintRenderer';
import { HardRoundRenderer } from './renderers/HardRoundRenderer';
import { InkRenderer } from './renderers/InkRenderer';
import { AirbrushRenderer } from './renderers/AirbrushRenderer';
import { CharcoalRenderer } from './renderers/CharcoalRenderer';
import { StylizedRenderer } from './renderers/StylizedRenderer';

export class BrushEngine {
    public color: string = '#2c3e50';
    public profile: IBrushProfile;
    public lastDrawingProfile: IBrushProfile;

    private toolStates: Map<string, IBrushProfile> = new Map();
    private toolColors: Map<string, string> = new Map();

    private lastPoint: BasePoint | null = null;
    private leftoverDistance: number = 0;
    private points: BasePoint[] = [];

    private renderers: Map<string, IBrushRenderer> = new Map();

    constructor(initialProfile: IBrushProfile) {
        this.profile = { ...initialProfile };
        this.lastDrawingProfile = { ...initialProfile };

        this.renderers.set('basic', new BasicRenderer());
        this.renderers.set('fill', new FillRenderer());
        this.renderers.set('paint', new PaintRenderer());
        this.renderers.set('hard-round', new HardRoundRenderer());
        this.renderers.set('ink', new InkRenderer());
        this.renderers.set('airbrush', new AirbrushRenderer());
        this.renderers.set('charcoal', new CharcoalRenderer());
        this.renderers.set('stylized', new StylizedRenderer());

        this.getRenderer().updateTip?.(this.profile, this.color);
    }

    private getRenderer(): IBrushRenderer {
        const renderer = this.renderers.get(this.profile.renderer);
        if (!renderer) throw new Error(`Renderer ${this.profile.renderer} no encontrado`);
        return renderer;
    }

    public useProfile(baseProfile: IBrushProfile) {
        if (!this.toolStates.has(baseProfile.id)) {
            this.toolStates.set(baseProfile.id, { ...baseProfile });
            this.toolColors.set(baseProfile.id, this.color);
        }
        this.profile = this.toolStates.get(baseProfile.id)!;
        this.color = this.toolColors.get(baseProfile.id)!;

        if (this.profile.id !== 'eraser-hard') {
            this.lastDrawingProfile = this.profile;
        }

        this._refreshTip();
    }

    public setProfile(profile: IBrushProfile) {
        this.useProfile(profile);
    }

    public updateCurrentSize(size: number) {
        this.profile.baseSize = size;
        if (this.lastDrawingProfile.id === this.profile.id) {
            this.lastDrawingProfile = this.profile;
        }
        this._refreshTip();
    }

    public updateCurrentOpacity(opacity: number) {
        this.profile.baseOpacity = opacity;
        if (this.lastDrawingProfile.id === this.profile.id) {
            this.lastDrawingProfile = this.profile;
        }
        this._refreshTip();
    }

    public setColor(color: string) {
        this.color = color;
        this.toolColors.set(this.profile.id, color);
        this._refreshTip();
    }

    private _refreshTip(): void {
        const renderer = this.getRenderer();
        renderer.forceInvalidateTip?.();
        renderer.updateTip?.(this.profile, this.color);
    }

    /** true si el perfil activo borra (destination-out). */
    public isErasing(profile: IBrushProfile = this.profile): boolean {
        return profile.blendMode === 'destination-out';
    }

    public beginStroke(sink: StampSink, data: BasePoint): void {
        this.lastPoint = { ...data };
        this.points = [data];
        this.leftoverDistance = 0;

        const renderer = this.getRenderer();
        renderer.updateTip?.(this.profile, this.color);
        renderer.beginStroke(this.profile, this.color, data);

        // Grano de papel: propiedad del sink GPU (live y reproducción usan la misma)
        if (sink instanceof StrokeGeometry) {
            sink.grain = this.profile.paperGrain ?? 0;
            sink.grainScale = this.profile.paperGrainScale ?? 1.6;
        }

        if (this.profile.renderer === 'fill') return;

        renderer.stamp(sink, this.profile, this.color, data.x, data.y, data.pressure);
    }

    public drawMove(sink: StampSink, rawData: BasePoint, isLivePreview: boolean = false): void {
        if (!this.lastPoint) return;

        const renderer = this.getRenderer();
        const data = renderer.transformInput ? renderer.transformInput(this.profile, rawData) : rawData;

        this.points.push(data);
        if (renderer.drawMoveLive && isLivePreview) {
            renderer.drawMoveLive(sink, this.profile, this.color, this.points);
            return;
        }

        const smoothFactor = 1 - this.profile.smoothing;
        const currentPressure = smoothFactor * data.pressure + (1 - smoothFactor) * this.lastPoint.pressure;
        const dx = data.x - this.lastPoint.x;
        const dy = data.y - this.lastPoint.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        const baseStep = Math.max(1.0, this.profile.baseSize * this.profile.spacing);
        const step = renderer.getStep
            ? renderer.getStep(this.profile, baseStep, currentPressure, dx, dy)
            : baseStep;

        let traveled = step - this.leftoverDistance;

        while (traveled <= distance) {
            const t = distance > 0 ? traveled / distance : 0;
            const stampX = this.lastPoint.x + dx * t;
            const stampY = this.lastPoint.y + dy * t;
            const stampP = this.lastPoint.pressure + (currentPressure - this.lastPoint.pressure) * t;
            renderer.stamp(sink, this.profile, this.color, stampX, stampY, stampP);
            traveled += step;
        }

        this.leftoverDistance = distance - (traveled - step);
        this.lastPoint = { ...data, pressure: currentPressure };
    }

    public endStroke(sink?: StampSink): void {
        const renderer = this.getRenderer();
        renderer.endStroke(sink ?? NULL_SINK, this.profile, this.color, this.points);
        this.lastPoint = null;
        this.points = [];
        this.leftoverDistance = 0;
    }

    /**
     * Reproduce un trazo histórico (perfil/color/tamaño/opacidad del evento) sobre
     * un sink. Usado por GeometryCache para construir la geometría GPU de cada trazo.
     */
    public reproduceStroke(
        sink: StampSink,
        actionProfile: IBrushProfile,
        actionColor: string,
        actionSize: number,
        actionOpacity: number,
        decodedPoints: StrokePoint[]
    ): void {
        if (decodedPoints.length === 0) return;

        const prevColor = this.color;
        const prevProfile = this.profile;
        const prevPoints = this.points;
        const prevLast = this.lastPoint;
        const prevLeftover = this.leftoverDistance;

        this.profile = { ...actionProfile, baseSize: actionSize, baseOpacity: actionOpacity };
        this.color = actionColor;

        const renderer = this.getRenderer();
        renderer.forceInvalidateTip?.();
        renderer.updateTip?.(this.profile, this.color);

        this.beginStroke(sink, decodedPoints[0]);
        for (let i = 1; i < decodedPoints.length; i++) {
            this.drawMove(sink, decodedPoints[i], false);
        }
        this.endStroke(sink);

        this.profile = prevProfile;
        this.color = prevColor;
        this.points = prevPoints;
        this.lastPoint = prevLast;
        this.leftoverDistance = prevLeftover;

        renderer.forceInvalidateTip?.();
        this.getRenderer().updateTip?.(this.profile, this.color);
    }
}
