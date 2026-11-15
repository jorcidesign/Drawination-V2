# Roadmap V1: Drawination-V2 ("Concepts en la Web")

Objetivo: Consolidar la V1 Single-Player con rendimiento WebGL2 nativo, lienzo infinito y flujo de exportación por Artboard Flotante.

## Checklist de Pilares V1

1. **Infinite Canvas & Cámara 2D**
   - [ ] Eliminar límite `1180x1180` en `CanvasEngine`.
   - [ ] Matriz de vista/proyección en `ViewportManager` conectada directo a shaders WebGL2 (pan, zoom `0.1x–30x`, rotación sin pixelación).
   - [ ] **Artboard Flotante**: Marco movible y redimensionable (`x, y, width, height`) con presets (`1080x1920`, `1920x1080`, `1180x1180`).

2. **Migración a WebGL2 Nativo (Preservando `BrushEngine`)**
   - [ ] Backend `WebGL2Renderer` con FBOs por capa + `liveStrokeFBO`.
   - [ ] Instanced Stamp Rendering + Fragment Shaders para los 8 perfiles actuales (`airbrush`, `charcoal`, `ink`, `hard-round`, `paint`, `fill`, `basic`, `stylized`).
   - [ ] Viewport culling usando `SpatialHashGrid`.

3. **Transform Handle Mejorado + Nudge Vectorial**
   - [ ] Handles en espacio de pantalla (tamaño constante independiente del zoom) en `TransformHandleTool`.
   - [ ] Nueva herramienta **Empuje / Nudge** (`NudgeTool` + `NudgeCommand`) con deformación vectorial por radio y Undo/Redo completo.

4. **Color Picker & Eyedropper Custom**
   - [ ] Cuentagotas custom leyendo píxeles del framebuffer compuesto (`gl.readPixels`), sin depender de `window.EyeDropper` (100% compatible con Linux/Wayland).
   - [ ] Refinamiento de `ColorPanel.ts`.

5. **Soporte de Imágenes (Moodboard)**
   - [ ] Importar imágenes (Drag & Drop, Ctrl+V, selector) almacenadas en IndexedDB (`StorageManager`).
   - [ ] Renderizado como texturas WebGL2, selección con `LassoTool` y transformación con `TransformHandleTool`.

6. **Soporte de Capas Dinámicas**
   - [ ] Gestión de FBOs por capa en `LayerManager`, respetando `layerOrder`, `opacity` y `visible`.

7. **Visor y Exportador de Timelapse Dual**
   - [ ] **Reproducción en vivo** sobre el Infinite Canvas bloqueando trazos mientras `isPlaying === true`.
   - [ ] **Exportación de Video** usando el `FloatingArtboard` como cámara de recorte/encuadre.
