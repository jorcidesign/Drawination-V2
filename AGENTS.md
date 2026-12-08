# AGENTS.md — Drawination-V2

Guía operativa para agentes de código y colaboradores trabajando en **Drawination-V2** (`Concepts en la Web`).

## Stack y Comandos
- **Lenguaje / Bundler**: TypeScript (~5.9) + Vite (^7.3), sin framework UI pesado (DOM/CSS modular + `iro` + `sortablejs`).
- **Instalar dependencias**: `npm install`
- **Servidor de desarrollo**: `npm run dev`
- **Build y verificación de tipos**: `npm run build` (`tsc && vite build`)

## Flujo de Ramas y Worktrees
- Rama base de integración: `develop`
- Worktree de migración V1: `../worktrees/drawination-v2-v1-webgl-migration` (rama `feat/v1-webgl-migration`)

## Reglas de Oro (No Romper el Núcleo)
1. **Preservar la serialización binaria**: `src/core/io/BinarySerializer.ts` (`COORD_SCALE = 100`, `PRESSURE_SCALE = 1023`, Delta + ZigZag + VarInt) debe mantener compatibilidad hacia atrás con proyectos guardados en IndexedDB.
2. **Preservar el modelo de comandos e historial**: `src/history/HistoryManager.ts`, `TimelineEvent[]`, `UndoRedoController.ts` y `src/history/commands/*` son la fuente de verdad para Undo/Redo infinito y Timelapse.
3. **Preservar la matemática de suavizado**: `OneEuroFilter.ts`, `CatmullRom.ts`, `RDPSimplifier.ts` y `StrokeStabilizer.ts` ya están calibrados; al migrar a WebGL2 se sustituye el backend de rasterización, no la lógica de muestreo de puntos.
4. **No usar `window.EyeDropper`**: Falla en Linux/Wayland. Usar lectura directa del framebuffer WebGL (`gl.readPixels`).

## Documentación de Referencia
- `context/ARCHITECTURE.md` — Mapa de módulos actuales y arquitectura objetivo.
- `context/ALGORITHMS.md` — Detalle de algoritmos actuales y patrones inspirados en Concepts.
- `context/V1_ROADMAP.md` — Requerimientos y fases de la migración V1 (WebGL2 + Infinite Canvas).
- **Binarios de Concepts (Reverse Engineering)**: Extraídos en `/tmp/concepts_ref/x64/` (`TopHatch.Concepts.Core.dll`, `TopHatch_Concepts_Core.winmd`, fuente `/home/jorge/Downloads/concepts_win_standalone_installer.msixbundle`). Úsalos para inspeccionar símbolos/patrones de `SelectionTransform`, *Nudge*, *Stamp Rendering / Grain Shaders*, `TreeStrokeSet` y *Tile Exports*.
