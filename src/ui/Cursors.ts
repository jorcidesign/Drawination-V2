// src/ui/Cursors.ts
//
// Cursores del lienzo por herramienta / estado. CSS no tiene cursor de rotación,
// así que se generan como SVG en data-URI (con contorno blanco para que se vean
// sobre fondos claros y oscuros) y un cursor de reserva estándar.

function svgCursor(svg: string, hotX: number, hotY: number, fallback: string): string {
    return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

const ROTATE_PATH = 'M16 6a10 10 0 1 1-9.4 6.6M6.6 12.6 4 7.5m2.6 5.1 5-2.2';

const rotateSvg = (stroke: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="${ROTATE_PATH}" transform="translate(0 2)" stroke="#fff" stroke-width="5"/>
<path d="${ROTATE_PATH}" transform="translate(0 2)" stroke="${stroke}" stroke-width="2.2"/>
<circle cx="16" cy="18" r="2" fill="${stroke}" stroke="#fff" stroke-width="1"/>
</g></svg>`;

export const Cursors = {
    pan: 'grab',
    panning: 'grabbing',
    zoomIn: 'zoom-in',
    zoomOut: 'zoom-out',
    rotate: svgCursor(rotateSvg('#1a1a1a'), 16, 18, 'alias'),
    rotating: svgCursor(rotateSvg('#0a84ff'), 16, 18, 'grabbing'),
} as const;
