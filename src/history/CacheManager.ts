// src/history/CacheManager.ts
//
// V1 (WebGL2): los snapshots raster por evento (ImageBitmap en RAM + PNG en
// IndexedDB) ya no son necesarios — la escena se re-rasteriza desde geometría
// vectorial cacheada en GPU (ver core/render/gpu/GeometryCache.ts).
//
// Se conserva la API que usa HistoryManager (garbageCollect / invalidateFrom /
// clearAll) como no-ops para no alterar el núcleo del historial, y se eliminan
// las bases de datos de snapshots heredadas para liberar disco.

const LEGACY_DATABASES = ['DrawinationCacheDB', 'DrawinationCheckpointDB'];

export class CacheManager {
    constructor() {
        for (const name of LEGACY_DATABASES) {
            try { indexedDB.deleteDatabase(name); } catch { /* sin IndexedDB */ }
        }
    }

    public garbageCollect(_validEventIds: string[]): void { }

    public invalidateFrom(_eventId: string, _allEventIds: string[]): void { }

    public clearAll(): void { }

    public getStats() {
        return { memoryCacheSize: 0 };
    }
}
