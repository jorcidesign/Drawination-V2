// src/core/render/gpu/StampSink.ts
//
// Contrato entre los IBrushRenderer (lógica de muestreo/dinámica de presión, intacta)
// y el backend de rasterización. En V1 los renderers ya NO dibujan en un
// CanvasRenderingContext2D: emiten primitivas GPU que se agrupan por tipo en
// buffers instanciados (inspirado en CommonStampStroke / CustomStampStrokeGrain de Concepts).
//
//   ellipse  → SDF elíptico sólido (hard-round, lápiz fino, goma, tinta sin fibras)
//   tip      → quad texturizado con la punta generada por CPU (grano lápiz, aerógrafo, carboncillo)
//   ink      → elipse SDF con fibras recortadas (felt tip de InkRenderer)
//   capsule  → segmento con extremos redondos (cerdas de PaintRenderer)
//   polygon  → relleno nonzero con opacidad uniforme (FillRenderer)
//   circles  → unión de círculos con opacidad uniforme (StylizedRenderer)

export interface InkFiber {
    nx: number;
    lengthRatio: number;
    fiberWidth: number;
    offsetY: number;
}

/** Punta rasterizada en CPU. `key` debe identificar unívocamente su contenido. */
export interface TipSource {
    key: string;
    canvas: HTMLCanvasElement;
}

export interface StampSink {
    ellipse(x: number, y: number, rx: number, ry: number, rotation: number, opacity: number): void;
    tip(tip: TipSource, x: number, y: number, halfW: number, halfH: number, rotation: number, opacity: number): void;
    ink(fiberKey: string, fibers: InkFiber[], x: number, y: number, rx: number, ry: number, rotation: number, opacity: number): void;
    capsule(x0: number, y0: number, x1: number, y1: number, halfWidth: number, opacity: number): void;
    /** Polígono plano [x0,y0,x1,y1,...] relleno con regla nonzero. */
    polygon(points: ArrayLike<number>, opacity: number): void;
    /** Unión de círculos [x,y,r,...] con opacidad uniforme (sin acumulación interna). */
    circles(circles: ArrayLike<number>, opacity: number): void;
    /** Descarta todo lo emitido (previews en vivo que se redibujan completos). */
    clear(): void;
}

/** Sink nulo — útil para simular el estado del renderer sin dibujar. */
export const NULL_SINK: StampSink = {
    ellipse() { }, tip() { }, ink() { }, capsule() { }, polygon() { }, circles() { }, clear() { },
};
