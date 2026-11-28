// src/core/engine/Artboard.ts
//
// Artboard Flotante: rectángulo en coordenadas del mundo infinito que actúa como
// cámara virtual para exportar PNG/Video y para el timelapse exportado.
// (ArtboardModel / ArtboardEditor / ArtboardPreset en TopHatch.Concepts.Core)

export interface ArtboardRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface ArtboardPreset {
    id: string;
    label: string;
    width: number;
    height: number;
}

export const ARTBOARD_PRESETS: ArtboardPreset[] = [
    { id: 'square', label: 'Cuadrado 1180×1180', width: 1180, height: 1180 },
    { id: 'story', label: 'Vertical 1080×1920', width: 1080, height: 1920 },
    { id: 'landscape', label: 'Horizontal 1920×1080', width: 1920, height: 1080 },
];

const STORAGE_KEY = 'drawination_artboard_v1';
const MIN_SIZE = 16;

export class Artboard {
    public x = 0;
    public y = 0;
    public width = 1180;
    public height = 1180;
    public visible = true;

    private listeners: Array<() => void> = [];

    constructor(width = 1180, height = 1180) {
        this.width = width;
        this.height = height;
        this.load();
    }

    public get rect(): ArtboardRect {
        return { x: this.x, y: this.y, width: this.width, height: this.height };
    }

    public onChange(fn: () => void): void {
        this.listeners.push(fn);
    }

    public set(rect: Partial<ArtboardRect>, persist = true): void {
        if (rect.x !== undefined) this.x = rect.x;
        if (rect.y !== undefined) this.y = rect.y;
        if (rect.width !== undefined) this.width = Math.max(MIN_SIZE, Math.round(rect.width));
        if (rect.height !== undefined) this.height = Math.max(MIN_SIZE, Math.round(rect.height));
        if (persist) this.save();
        for (const l of this.listeners) l();
    }

    /** Aplica un preset conservando el centro actual. */
    public applyPreset(preset: ArtboardPreset): void {
        const cx = this.x + this.width / 2;
        const cy = this.y + this.height / 2;
        this.set({
            width: preset.width,
            height: preset.height,
            x: Math.round(cx - preset.width / 2),
            y: Math.round(cy - preset.height / 2),
        });
    }

    public contains(px: number, py: number): boolean {
        return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
    }

    private save(): void {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.rect));
        } catch { /* modo privado */ }
    }

    private load(): void {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const r = JSON.parse(raw) as Partial<ArtboardRect>;
            if ([r.x, r.y, r.width, r.height].every(v => typeof v === 'number' && Number.isFinite(v))) {
                this.x = r.x!; this.y = r.y!;
                this.width = Math.max(MIN_SIZE, r.width!);
                this.height = Math.max(MIN_SIZE, r.height!);
            }
        } catch { /* ignorar */ }
    }
}
