import type { TourCamera, TourScene } from "../tour-scene.js";

/** Una vista nueva: siempre nace pendiente, sin puntos (los lee `completeTourScene`). */
export type NewTourScene = Pick<
  TourScene,
  "brokerId" | "listingId" | "name" | "sortOrder" | "storagePath" | "bytes" | "checksum" | "flip"
> & { startCamera: TourCamera | null };

/** Lo que se puede cambiar de una vista (sin el campo, queda como estaba). */
export type TourScenePatch = {
  name?: string;
  startCamera?: TourCamera | null;
  flip?: boolean;
};

/**
 * Las vistas del recorrido 3D de cada propiedad (`listing_tour_scenes`, spec F13 §4.5). Validar es
 * de core. Únicas por `storage_path` y por `(listing_id, checksum)`.
 * Errores (`AppError`):
 * - `create` que choca con uno de esos únicos → `TOUR_SCENE_CONFLICT` (409: dos pedidos del mismo
 *   archivo a la vez; el siguiente la encuentra con `findByChecksum`);
 * - `reorder` con ids que no son exactamente las vistas de la propiedad → `TOUR_ORDER_INVALID`,
 *   sin cambiar nada;
 * - fallo de conexión → `DB_UNAVAILABLE`, reintentable.
 */
export interface TourSceneRepository {
  /** Las vistas de la propiedad (pendientes y listas), por `sortOrder` y luego por creación. */
  listByListing(listingId: string): Promise<TourScene[]>;
  get(id: string): Promise<TourScene | null>;
  findByChecksum(listingId: string, checksum: string): Promise<TourScene | null>;
  create(scene: NewTourScene): Promise<TourScene>;
  /** La deja lista con sus puntos; `null` si no existe. */
  markReady(id: string, pointCount: number): Promise<TourScene | null>;
  /** `null` si no existe. */
  update(id: string, patch: TourScenePatch): Promise<TourScene | null>;
  /** Fija el orden (`sortOrder` = la posición en `ids`) de todas las vistas de la propiedad. */
  reorder(listingId: string, ids: readonly string[]): Promise<void>;
  /** Borra la vista y la devuelve (para borrar su archivo); `null` si no existía. */
  delete(id: string): Promise<TourScene | null>;
}

/**
 * Lee el comienzo de un objeto de R2 (hasta `TOUR_SCENE.headReadBytes`) y lo descomprime en parte
 * (D19): devuelve los primeros bytes descomprimidos, o `null` si no es gzip o no se puede leer como
 * tal. Lo compone `server.ts` con `node:zlib` (core no depende de Node).
 */
export type TourSceneHeadReader = (storagePath: string) => Promise<Uint8Array | null>;
