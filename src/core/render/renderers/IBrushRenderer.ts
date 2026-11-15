import type { BasePoint } from '../../../input/InputManager';
import type { IBrushProfile } from '../profiles/IBrushProfile';
import type { StampSink } from '../gpu/StampSink';

// V1 (WebGL2): los renderers conservan su lógica de muestreo, presión, flujo y
// estabilización, pero ya no rasterizan: emiten primitivas sobre un StampSink.
// El aislamiento "two-pass" que antes hacía rebuildStroke() es innecesario:
// cada trazo tiene un único color y blending premultiplicado asociativo, por lo
// que acumular stamps directamente sobre el FBO de la capa es equivalente.
export interface IBrushRenderer {
    updateTip?(profile: IBrushProfile, color: string): void;
    forceInvalidateTip?(): void;
    transformInput?(profile: IBrushProfile, data: BasePoint): BasePoint;

    beginStroke(profile: IBrushProfile, color: string, startPt: BasePoint): void;
    getStep?(profile: IBrushProfile, baseStep: number, pressure: number, dx: number, dy: number): number;
    stamp(sink: StampSink, profile: IBrushProfile, color: string, x: number, y: number, pressure: number): void;
    drawMoveLive?(sink: StampSink, profile: IBrushProfile, color: string, points: BasePoint[]): void;
    endStroke(sink: StampSink, profile: IBrushProfile, color: string, points: BasePoint[]): void;
}

/** Estabilizador ponderado compartido (antes duplicado en cada renderer). */
export class WeightedStabilizer {
    private buffer: BasePoint[] = [];

    public reset(start?: BasePoint): void {
        this.buffer = start ? [start] : [];
    }

    public apply(windowSize: number, data: BasePoint): BasePoint {
        if (windowSize <= 1) return data;

        this.buffer.push(data);
        if (this.buffer.length > windowSize) this.buffer.shift();

        // Promedio ponderado (puntos recientes pesan exponencialmente más)
        let totalWeight = 0, wx = 0, wy = 0, wp = 0;
        for (let i = 0; i < this.buffer.length; i++) {
            const weight = Math.pow(2, i);
            totalWeight += weight;
            wx += this.buffer[i].x * weight;
            wy += this.buffer[i].y * weight;
            wp += this.buffer[i].pressure * weight;
        }
        return { x: wx / totalWeight, y: wy / totalWeight, pressure: wp / totalWeight };
    }
}
