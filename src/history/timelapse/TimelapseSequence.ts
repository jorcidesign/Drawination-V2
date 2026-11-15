// src/history/timelapse/TimelapseSequence.ts
//
// Secuencia del Timelapse Dual (reproducción en vivo + export de video).
//
// V1: en lugar de una "playlist" que re-ejecuta comandos sobre canvas 2D, el
// timelapse es una sucesión de PREFIJOS del spine. Cada paso k muestra
// buildSceneFromState(computeTimelineState(spine[0..k))): exactamente el mismo
// pipeline declarativo que el lienzo (TRANSFORM, HIDE, NUDGE, IMAGE, capas y
// fondo incluidos), sin casos especiales ni keyframes raster. El renderer GPU
// sólo re-rasteriza las capas cuya firma cambia entre pasos.

import type { TimelineEvent } from '../TimelineTypes';
import type { CanvasRebuilder } from '../../core/render/CanvasRebuilder';
import { computeTimelineState } from '../computeTimelineState';
import { buildSceneFromState, type Scene } from '../../core/render/gpu/Scene';

export interface TimelapseStep {
    /** Longitud del prefijo del spine que produce este paso. */
    readonly prefix: number;
    /** Peso temporal relativo (1 = un trazo). */
    readonly weight: number;
    /** Cuenta como "trazo" en el contador de la UI. */
    readonly isDraw: boolean;
}

const WEIGHTS: Partial<Record<TimelineEvent['type'], number>> = {
    STROKE: 1, ERASE: 1, FILL: 1, DUPLICATE_GROUP: 1,
    IMAGE: 3, TRANSFORM: 3, NUDGE: 2, ZORDER: 1, HIDE: 2, BACKGROUND_COLOR: 2,
};

function isDrawType(t: TimelineEvent['type']): boolean {
    return t === 'STROKE' || t === 'ERASE' || t === 'FILL' || t === 'DUPLICATE_GROUP' || t === 'IMAGE';
}

function sameTargets(a: TimelineEvent, b: TimelineEvent): boolean {
    if (!a.targetIds || !b.targetIds || a.targetIds.length !== b.targetIds.length) return false;
    return a.targetIds.slice().sort().join(',') === b.targetIds.slice().sort().join(',');
}

export class TimelapseSequence {
    public readonly spine: TimelineEvent[];
    public readonly steps: TimelapseStep[];
    public readonly drawCount: number;
    public readonly totalWeight: number;
    /** Peso acumulado al FINAL de cada paso (para mapear tiempo → paso). */
    private readonly cumulative: number[];

    private lastPrefix = -1;
    private lastScene: Scene | null = null;

    constructor(spine: TimelineEvent[]) {
        this.spine = spine;
        const steps: TimelapseStep[] = [];
        let draws = 0;

        for (let i = 0; i < spine.length; i++) {
            const ev = spine[i];
            // Transformaciones consecutivas sobre la misma selección = un solo paso
            if (ev.type === 'TRANSFORM' && i + 1 < spine.length && spine[i + 1].type === 'TRANSFORM' && sameTargets(ev, spine[i + 1])) {
                continue;
            }
            const draw = isDrawType(ev.type);
            if (draw) draws++;
            steps.push({ prefix: i + 1, weight: WEIGHTS[ev.type] ?? 1, isDraw: draw });
        }

        this.steps = steps;
        this.drawCount = draws;
        let acc = 0;
        this.cumulative = steps.map(s => (acc += s.weight));
        this.totalWeight = acc;
    }

    public get length(): number { return this.steps.length; }

    /** Escena tras aplicar los pasos [0, stepIndex] (−1 = lienzo vacío). */
    public sceneAt(stepIndex: number): Scene {
        const prefix = stepIndex < 0 ? 0 : this.steps[Math.min(stepIndex, this.steps.length - 1)].prefix;
        if (prefix === this.lastPrefix && this.lastScene) return this.lastScene;
        const scene = buildSceneFromState(computeTimelineState(this.spine.slice(0, prefix)));
        this.lastPrefix = prefix;
        this.lastScene = scene;
        return scene;
    }

    /** Número de trazos visibles tras el paso dado. */
    public drawsAt(stepIndex: number): number {
        let n = 0;
        for (let i = 0; i <= stepIndex && i < this.steps.length; i++) if (this.steps[i].isDraw) n++;
        return n;
    }

    /** Último paso completado cuando ha transcurrido `w` unidades de peso. */
    public stepAtWeight(w: number): number {
        // Búsqueda binaria sobre el acumulado
        let lo = 0, hi = this.cumulative.length - 1, ans = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (this.cumulative[mid] <= w) { ans = mid; lo = mid + 1; } else hi = mid - 1;
        }
        return ans;
    }

    public weightAtStep(stepIndex: number): number {
        return stepIndex < 0 ? 0 : this.cumulative[Math.min(stepIndex, this.cumulative.length - 1)];
    }

    /**
     * Carga desde IndexedDB los datos binarios de todos los trazos del spine
     * (los ocultos o transformados después también aparecen en pasos previos).
     */
    public async preloadData(rebuilder: CanvasRebuilder): Promise<void> {
        const ids: string[] = [];
        for (const ev of this.spine) {
            if ((ev.type === 'STROKE' || ev.type === 'ERASE' || ev.type === 'FILL') && !ev.data && !ev.decodedPoints) {
                ids.push(ev.id);
            }
        }
        if (ids.length > 0) await rebuilder.loadMissing(ids, false);
    }

    /** Pasos que introducen imágenes (para precargar sus texturas). */
    public imageStepIndices(): number[] {
        const out: number[] = [];
        this.steps.forEach((s, idx) => { if (this.spine[s.prefix - 1].type === 'IMAGE') out.push(idx); });
        return out;
    }
}
