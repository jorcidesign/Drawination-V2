# Arquitectura de Drawination-V2

## Estado Actual (Baseline en `develop`)
Drawination-V2 posee una arquitectura modular desacoplada en capas:

- **`src/app/`**: `DrawinationApp.ts` (bootstrap), `AppContainer.ts` (DI / ciclo de vida), `WorkspaceController.ts`.
- **`src/core/engine/`**:
  - `CanvasEngine.ts`: Actualmente crea 10 `<canvas>` HTML fijos (`1180x1180`) + `paintingCanvas` (para trazo en curso) dentro de `transformContainer`.
  - `LayerManager.ts`: Sincroniza visibilidad, opacidad y `zIndex` de las 10 capas en el DOM.
- **`src/core/camera/`**:
  - `ViewportManager.ts`: Maneja `x, y, zoom (0.1–30), angle, scaleX` y conversión `screenToCanvas()`. Actualmente aplica CSS `transform` sobre `transformContainer`.
- **`src/core/render/`**:
  - `BrushEngine.ts`: Orquesta `IBrushProfile` y `IBrushRenderer` (`basic`, `fill`, `paint`, `hard-round`, `ink`, `airbrush`, `charcoal`, `stylized`) con flujo *two-pass* (`paintingCanvas` → `commitPaintingCanvas()`).
  - `CanvasRebuilder.ts`: Reconstruye el lienzo desde `TimelineEvent[]`.
- **`src/history/`**:
  - `HistoryManager.ts`, `CheckpointManager.ts`, `CacheManager.ts`, `UndoRedoController.ts` (con interceptores como `TransformHandleTool`).
  - `TimelapsePlayer.ts` & `TimelapseViewer.ts`: Reproducción cronológica colapsando `TRANSFORM` consecutivos mediante `DOMMatrix`.
- **`src/tools/`**:
  - Dibujo: `PencilTool`, `EraserTool`, `VectorEraserTool`.
  - Interacción: `PanTool`, `ZoomTool`, `RotateTool`, `LassoTool`, `MoveTool`, `BackgroundTool`, `TransformHandleTool` (`TransformSandbox`, `TransformGestureHandler`, `TransformHandleRenderer`, `TransformContextActions`).
- **`src/storage/`**: `StorageManager.ts` (IndexedDB) + `src/workers/CompressionWorker.ts`.
- **`src/export/`**: `ExportManager.ts` (PNG 2x y Video vía `MediaRecorder`).

## Arquitectura Objetivo V1 (WebGL2 + Infinite Canvas)
1. **Viewport único WebGL2**: Un solo `<canvas>` WebGL2 al 100% del viewport (`innerWidth x innerHeight * dpr`) con matriz de cámara 2D directa en los shaders (sin CSS `transform` sobre bitmaps fijos).
2. **Capas por Framebuffer (FBO)**: Cada capa lógica vive como textura/FBO en GPU, compuesta en el pass final respetando orden, opacidad y visibilidad.
3. **Artboard Flotante**: Marco movible y redimensionable en coordenadas del mundo infinito que actúa como cámara para exportación PNG/Video y timelapse.
4. **Spatial Culling Infinito**: `SpatialHashGrid` consulta solo los `StrokeItem` e `ImageItem` visibles dentro del frustum actual de la cámara.
