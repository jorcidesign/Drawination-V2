# Roadmap V1: Drawination-V2 ("Concepts en la Web")

Objetivo: Consolidar la V1 Single-Player con rendimiento WebGL2 nativo, lienzo infinito y flujo de exportación por Artboard Flotante.

## Checklist de Pilares V1

1. **Infinite Canvas & Cámara 2D**
   - [x] Eliminar límite `1180x1180` en `CanvasEngine`.
   - [x] Matriz de vista/proyección en `ViewportManager` conectada directo a shaders WebGL2 (pan, zoom `0.1x–30x`, rotación sin pixelación).
   - [x] **Artboard Flotante**: Marco movible y redimensionable (`x, y, width, height`) con presets (`1080x1920`, `1920x1080`, `1180x1180`).

2. **Migración a WebGL2 Nativo (Preservando `BrushEngine`)**
   - [x] Backend `WebGL2Renderer` con FBOs por capa + `liveStrokeFBO`.
   - [x] Instanced Stamp Rendering + Fragment Shaders para los 8 perfiles actuales (`airbrush`, `charcoal`, `ink`, `hard-round`, `paint`, `fill`, `basic`, `stylized`).
   - [x] Viewport culling usando `SpatialHashGrid`.

3. **Transform Handle Mejorado + Nudge Vectorial**
   - [x] Handles en espacio de pantalla (tamaño constante independiente del zoom) en `TransformHandleTool`.
   - [x] Nueva herramienta **Empuje / Nudge** (`NudgeTool` + `NudgeCommand`) con deformación vectorial por radio y Undo/Redo completo.

4. **Color Picker & Eyedropper Custom**
   - [x] Cuentagotas custom leyendo píxeles del framebuffer compuesto (`gl.readPixels`), sin depender de `window.EyeDropper` (100% compatible con Linux/Wayland).
   - [ ] Refinamiento de `ColorPanel.ts`.

5. **Soporte de Imágenes (Moodboard)**
   - [x] Importar imágenes (Drag & Drop, Ctrl+V, selector) almacenadas en IndexedDB (`StorageManager`).
   - [x] Renderizado como texturas WebGL2, selección con `LassoTool` y transformación con `TransformHandleTool`.

6. **Soporte de Capas Dinámicas**
   - [x] Gestión de FBOs por capa en `LayerManager`, respetando `layerOrder`, `opacity` y `visible`.

7. **Visor y Exportador de Timelapse Dual**
   - [x] **Reproducción en vivo** sobre el Infinite Canvas bloqueando trazos mientras `isPlaying === true`.
   - [x] **Exportación de Video** usando el `FloatingArtboard` como cámara de recorte/encuadre.

## Estado de implementación (2026-11-14, rama `feat/v1-webgl-migration`)
Implementado y compilando (`npm run build` OK); arranque verificado en Firefox headless sin errores.
**Pendiente de prueba interactiva en navegador** (dibujo, transform, nudge, imágenes, timelapse, export).

- Núcleo GPU: `src/core/render/gpu/` (`StrokeGeometry`, `Scene`, `GeometryCache`, `WebGL2Renderer`, `shaders.ts`), `src/core/gl/GLUtils.ts`, `src/core/math/Mat2D.ts`.
- Lienzo infinito + Artboard: `CanvasEngine`, `ViewportManager.fitRect`, `core/engine/Artboard.ts`, `tools/interaction/ArtboardTool.ts` (tecla `A`).
- Herramientas: `LiveStrokeSession` (lápiz/borrador), `LassoTool`, `TransformHandleTool` (selección flotante), `MoveTool` (TRANSFORM de la capa), `VectorEraserTool`, `NudgeTool` (tecla `N`, radio `[`/`]`), `EyedropperTool` (tecla `I`, lupa con `gl.readPixels`).
- Moodboard: `core/images/ImageImporter.ts` (botón, Drag & Drop, Ctrl+V), eventos `IMAGE`.
- Timelapse Dual: `history/timelapse/TimelapseSequence.ts` (prefijos del spine), `TimelapseViewer` (en vivo), `ExportManager` (PNG/video por Artboard).

### Iteración 2 (correcciones + RE de Concepts)
- **Pinceles**: texturas de punta con refcount + retención LRU (ya no se borran entre `releaseGpu`/`upload`); sampler de la unidad 0 desligado en modos sin textura (feedback loop que descartaba elipse/tinta/cápsula). Los 8 pinceles pintan en vivo 1:1 con el resultado final.
- **Cuentagotas**: snapshot CPU del framebuffer invalidado por cambios de contenido/cámara (~0.05 ms por muestra); `Alt` mantenido = cuentagotas temporal.
- **Cursores**: `ui/Cursors.ts` (grab/grabbing, zoom-in/out, rotación SVG).
- **Nudge suave**: subdivisión adaptativa (≤ R/7) de los segmentos bajo el pincel + relajación laplaciana ponderada por la caída (inspirado en `NudgeSliceRenderer`/`SliceState`).
- **Organizar (orden Z)**: evento `ZORDER` (`front`/`forward`/`backward`/`back`) aplicado declarativamente en `computeTimelineState` → Undo/Redo y Timelapse. HelpBar + `Ctrl(+Shift)+[`/`]`. Los `ERASE` no cuentan como nivel. La selección flotante se recorta con lo que queda por encima en su capa.
- **Grano de papel** (`CustomStampStrokeGrain`: GrainTexture/GrainZoom): ruido procedural en espacio local del trazo para lápiz y carboncillo (`paperGrain`, `paperGrainScale` en el perfil), con desvanecimiento sub-píxel.
- **Capas**: no se pinta/empuja sobre capas bloqueadas u ocultas (`ThisLayerIsLocked`/`ThisLayerIsHidden`).

### Limitaciones conocidas
- Al cambiar el orden Z de un trazo por encima de un `ERASE` que lo afectaba, el borrado deja de aplicarse (el borrado es ráster por capa).
- Duplicar (`SELECTION_DUPLICATE`) aún no clona imágenes (sólo trazos).
- `CanvasEngine.preloadImages` usa sondeo; conviene sustituirlo por promesas del renderer.
- El preview del Nudge reconstruye la `Scene` por frame (O(n)); suficiente para V1, optimizable con overrides en el motor.
- `ColorPanel.ts` sin refinar.

