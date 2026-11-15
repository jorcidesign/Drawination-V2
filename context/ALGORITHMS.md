# Algoritmos de Drawination-V2 y Referencia Concepts

## 1. Algoritmos Ya Implementados en Drawination-V2

### Serialización Binaria (`src/core/io/BinarySerializer.ts`)
- Cuantización: `COORD_SCALE = 100` (centésimas de píxel), `PRESSURE_SCALE = 1023` (10 bits), `t` en milisegundos.
- Codificación diferencial (Delta encoding) respecto al punto anterior.
- **ZigZag encoding** para enteros con signo (`dx, dy, dp`) + **VarInt** (LEB128 sin signo), manteniendo ~4–8 bytes/punto en promedio.

### Estabilización y Curvas (`src/core/math/`, `src/core/input/`)
- **`OneEuroFilter.ts`**: Filtro pasa-bajos adaptativo en tiempo real que elimina *jitter* a baja velocidad sin introducir lag en trazos rápidos.
- **`StrokeStabilizer.ts`**: Estabilización de entrada del puntero.
- **`CatmullRom.ts`**: Interpolación de splines suaves pasando por los puntos de control.
- **`RDPSimplifier.ts`**: Ramer-Douglas-Peucker para reducir vértices redundantes manteniendo la fidelidad geométrica.
- **`ValueNoise2D.ts`**: Ruido 2D procedural para texturas orgánicas (carboncillo/pintura).

### Indexación Espacial (`src/core/math/SpatialHashGrid.ts`)
- Grilla espacial hash con `cellSize = 128` y claves `"x,y"` (`Math.floor(coord / cellSize)`).
- Soporta coordenadas negativas de forma nativa (listo para **lienzo infinito**).
- Permite `insert(id, bbox)`, `remove(id, bbox)` y `query(region)` en $O(1)$ amortizado por celda.

---

## 2. Algoritmos Inspirados en Concepts (`TopHatch.Concepts.Core`)

### A. Instanced Stamp Rendering (WebGL2)
En lugar de emitir miles de `drawImage` en Canvas 2D:
- Se muestrea la curva Catmull-Rom a intervalos regulares por **longitud de arco** (`leftoverDistance`).
- Se empaquetan los stamps en un `Float32Array` instanciado: `(x, y, size, opacity, angle, pressure)`.
- Se renderiza el trazo completo en **una sola draw call** (`gl.drawArraysInstanced`) usando shaders GLSL para la punta (*tip*) y grano de papel (*grain*) en espacio de pantalla o mundo.

### B. Herramienta Empuje / Nudge (Deformación Vectorial)
A diferencia del licuado raster:
- Al mover el cursor con radio $R$ y desplazamiento $\Delta = (\Delta x, \Delta y)$:
  1. Consultar `SpatialHashGrid.query(cursorBbox)` para obtener trazos candidatos.
  2. Para cada punto $P_i$ dentro de cada trazo candidato, calcular distancia $d = \|P_i - C\|$.
  3. Si $d < R$, aplicar desplazamiento con caída suave (*smooth falloff*):
     $$w = \left(1 - \left(\frac{d}{R}\right)^2\right)^2, \quad P'_i = P_i + w \cdot \Delta$$
  4. Recalcular `BoundingBox`, actualizar `SpatialHashGrid` y guardar `NudgeCommand` en `HistoryManager`.

### C. Timelapse Dual y Colapso de Matrices
- `TimelapsePlayer.ts` ya colapsa transformaciones consecutivas (`DOMMatrix.multiply`).
- **En Infinite Canvas**: Bloquear entrada de dibujo (`isPlaying = true`) mientras se reproduce en el lienzo vivo.
- **En Exportación por Artboard**: Proyectar los eventos usando la matriz del rectángulo `FloatingArtboard` como cámara virtual fija hacia un FBO de exportación.
