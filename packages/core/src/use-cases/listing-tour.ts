import { inScope } from "../access.js";
import { AppError } from "../errors.js";
import type { Listing } from "../listing.js";
import { assertCan, scopeOf } from "../permissions.js";
import type { ListingRepository } from "../ports/listing-repository.js";
import type { MediaStorage, SignedUpload } from "../ports/media-storage.js";
import type { TourSceneHeadReader, TourSceneRepository } from "../ports/tour-scene-repository.js";
import {
  normalizeTourSceneName,
  parseSpzHeader,
  TOUR_SCENE,
  type TourCamera,
  type TourScene,
  tourCameraSchema,
  tourScenePath,
} from "../tour-scene.js";
import type { User } from "../user.js";

// El recorrido 3D propio de una propiedad (spec F13 §4.5, ADR-0050): pedir la subida de una vista
// (URL prefirmada con tamaño y sha256, ADR-0025), completarla (la API revisa la cabecera SPZ leyendo
// solo el comienzo del objeto), listarlas, cambiarlas, ordenarlas y quitarlas. Permiso: el de
// editar la propiedad (`listings.manage`); lo de otro corredor no existe (`LISTING_NOT_FOUND`).

type Actor = Pick<User, "role" | "brokerId">;

type Listings = { listings: Pick<ListingRepository, "get"> };

const SHA256_HEX = /^[0-9a-f]{64}$/;

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

const invalid = (message: string, details: Record<string, unknown> = {}) =>
  new AppError("TOUR_SCENE_INVALID", message, { details });

const sceneNotFound = (sceneId: string) =>
  new AppError("TOUR_SCENE_NOT_FOUND", "Esa vista del recorrido 3D no existe", {
    details: { sceneId },
  });

async function ownedListing(deps: Listings, actor: Actor, listingId: string): Promise<Listing> {
  const listing = await deps.listings.get(listingId);
  if (listing === null || !inScope(scopeOf(actor), listing.brokerId)) {
    throw new AppError("LISTING_NOT_FOUND", `No existe el aviso ${listingId}`, {
      details: { listingId },
    });
  }
  assertCan(actor, "listings.manage", listing.brokerId);
  return listing;
}

async function ownedScene(
  tourScenes: Pick<TourSceneRepository, "get">,
  listing: Listing,
  sceneId: string,
): Promise<TourScene> {
  const scene = await tourScenes.get(sceneId);
  if (scene === null || scene.listingId !== listing.id) throw sceneNotFound(sceneId);
  return scene;
}

function checkName(name: string): string {
  const clean = normalizeTourSceneName(name);
  if (clean === null) {
    throw invalid(
      `El nombre de la vista va de 1 a ${TOUR_SCENE.nameMax} caracteres («Exterior», «Living»)`,
    );
  }
  return clean;
}

function checkCamera(camera: TourCamera): TourCamera {
  const parsed = tourCameraSchema.safeParse(camera);
  if (!parsed.success) {
    throw invalid(
      "El punto inicial no sirve: posición y objetivo con 3 números entre -1000 y 1000, distintos entre sí",
    );
  }
  return parsed.data;
}

export type RequestTourSceneUploadDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "listByListing" | "findByChecksum" | "create">;
  storage: Pick<MediaStorage, "signedUploadUrl">;
};

export type RequestTourSceneUploadInput = {
  listingId: string;
  name: string;
  /** Tamaño exacto del archivo, en bytes. */
  size: number;
  /** sha256 del archivo, en hexadecimal. */
  sha256: string;
  startCamera?: TourCamera | null;
  flip?: boolean;
};

/** La vista y su subida: `upload` es `null` si ese archivo ya es una vista lista. */
export type TourSceneUpload = { scene: TourScene; upload: SignedUpload | null };

/**
 * Crea una vista **pendiente** y firma su `PUT` directo a R2 (spec F13 §4.5.1): con el tamaño
 * exacto y el sha256, así R2 rechaza otro largo u otro contenido. El mismo archivo otra vez es la
 * misma vista (firma de nuevo si sigue pendiente; `upload: null` si ya está lista). Errores:
 * `TOUR_SCENE_INVALID` (nombre, tamaño, sha256 o cámara), `TOUR_SCENE_TOO_LARGE` (más de 60 MB) y
 * `TOUR_SCENES_LIMIT` (ya tiene `TOUR_SCENE.maxScenes` vistas).
 */
export async function requestTourSceneUpload(
  deps: RequestTourSceneUploadDeps,
  actor: Actor,
  input: RequestTourSceneUploadInput,
): Promise<TourSceneUpload> {
  const listing = await ownedListing(deps, actor, input.listingId);
  const name = checkName(input.name);
  if (!Number.isSafeInteger(input.size) || input.size <= 0) {
    throw invalid("El tamaño del archivo no sirve", { size: input.size });
  }
  if (input.size > TOUR_SCENE.maxBytes) {
    throw new AppError(
      "TOUR_SCENE_TOO_LARGE",
      `El escaneo pasa de ${mb(TOUR_SCENE.maxBytes)}: expórtalo con menos detalle desde Scaniverse`,
      { details: { size: input.size, maxBytes: TOUR_SCENE.maxBytes } },
    );
  }
  const sha256 = input.sha256.toLowerCase();
  if (!SHA256_HEX.test(sha256)) throw invalid("El sha256 del archivo no sirve");
  const startCamera =
    input.startCamera === undefined || input.startCamera === null
      ? null
      : checkCamera(input.startCamera);

  const sign = (scene: TourScene) =>
    deps.storage.signedUploadUrl(scene.storagePath, {
      contentType: TOUR_SCENE.contentType,
      contentLength: scene.bytes,
      sha256: scene.checksum,
      ttlSeconds: TOUR_SCENE.urlTtlSeconds,
    });

  const existing = await deps.tourScenes.findByChecksum(listing.id, sha256);
  if (existing !== null) {
    return { scene: existing, upload: existing.status === "ready" ? null : await sign(existing) };
  }
  const scenes = await deps.tourScenes.listByListing(listing.id);
  if (scenes.length >= TOUR_SCENE.maxScenes) {
    throw new AppError(
      "TOUR_SCENES_LIMIT",
      `La propiedad ya tiene ${TOUR_SCENE.maxScenes} vistas 3D: quita una antes de subir otra`,
      { details: { max: TOUR_SCENE.maxScenes } },
    );
  }
  const scene = await deps.tourScenes.create({
    brokerId: listing.brokerId,
    listingId: listing.id,
    name,
    sortOrder: scenes.reduce((max, other) => Math.max(max, other.sortOrder + 1), 0),
    storagePath: tourScenePath(listing.brokerId, listing.id, sha256),
    bytes: input.size,
    checksum: sha256,
    startCamera,
    flip: input.flip ?? false,
  });
  return { scene, upload: await sign(scene) };
}

export type CompleteTourSceneDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "get" | "markReady" | "delete">;
  storage: Pick<MediaStorage, "head" | "delete">;
  readHead: TourSceneHeadReader;
};

/**
 * Termina la subida de una vista (spec F13 §4.5.1, D19): el objeto debe estar en R2 con su tamaño
 * (si no, `TOUR_SCENE_UPLOAD_MISSING`, y se puede volver a subir) y su comienzo, descomprimido,
 * debe ser una cabecera SPZ válida. Si no lo es, borra la vista y el objeto y responde
 * `TOUR_SCENE_FILE_INVALID`. Una vista ya lista se devuelve tal cual.
 */
export async function completeTourScene(
  deps: CompleteTourSceneDeps,
  actor: Actor,
  input: { listingId: string; sceneId: string },
): Promise<TourScene> {
  const listing = await ownedListing(deps, actor, input.listingId);
  const scene = await ownedScene(deps.tourScenes, listing, input.sceneId);
  if (scene.status === "ready") return scene;

  const stored = await deps.storage.head(scene.storagePath);
  if (stored === null || stored.size !== scene.bytes) {
    if (stored !== null) await deps.storage.delete(scene.storagePath);
    throw new AppError(
      "TOUR_SCENE_UPLOAD_MISSING",
      "El escaneo no llegó completo: vuelve a subirlo",
      { details: { sceneId: scene.id } },
    );
  }
  const head = await deps.readHead(scene.storagePath);
  const header = head === null ? null : parseSpzHeader(head);
  if (header === null) {
    await deps.tourScenes.delete(scene.id);
    await deps.storage.delete(scene.storagePath);
    throw new AppError(
      "TOUR_SCENE_FILE_INVALID",
      "El archivo no es un escaneo SPZ (expórtalo desde Scaniverse como .spz)",
      { details: { sceneId: scene.id } },
    );
  }
  const ready = await deps.tourScenes.markReady(scene.id, header.pointCount);
  if (ready === null) throw sceneNotFound(scene.id);
  return ready;
}

/** Una vista como la ven el panel y la CLI: con su URL firmada si está lista. */
export type TourSceneView = TourScene & { url: string | null };

export type ListTourScenesDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "listByListing">;
  storage: Pick<MediaStorage, "signedReadUrl">;
};

/** Las vistas de la propiedad, en su orden, con la URL firmada de las listas (1 hora). */
export async function listTourScenes(
  deps: ListTourScenesDeps,
  actor: Actor,
  listingId: string,
): Promise<TourSceneView[]> {
  const listing = await ownedListing(deps, actor, listingId);
  const scenes = await deps.tourScenes.listByListing(listing.id);
  return Promise.all(
    scenes.map(async (scene) => ({
      ...scene,
      url:
        scene.status === "ready"
          ? await deps.storage.signedReadUrl(scene.storagePath, TOUR_SCENE.urlTtlSeconds)
          : null,
    })),
  );
}

export type UpdateTourSceneDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "get" | "update">;
};

export type UpdateTourSceneInput = {
  listingId: string;
  sceneId: string;
  name?: string;
  /** `null` lo quita (la cámara parte en el origen). */
  startCamera?: TourCamera | null;
  flip?: boolean;
};

/** Cambia el nombre, el punto inicial o si se da vuelta una vista (`TOUR_SCENE_INVALID`). */
export async function updateTourScene(
  deps: UpdateTourSceneDeps,
  actor: Actor,
  input: UpdateTourSceneInput,
): Promise<TourScene> {
  const listing = await ownedListing(deps, actor, input.listingId);
  const scene = await ownedScene(deps.tourScenes, listing, input.sceneId);
  const updated = await deps.tourScenes.update(scene.id, {
    ...(input.name === undefined ? {} : { name: checkName(input.name) }),
    ...(input.startCamera === undefined
      ? {}
      : { startCamera: input.startCamera === null ? null : checkCamera(input.startCamera) }),
    ...(input.flip === undefined ? {} : { flip: input.flip }),
  });
  if (updated === null) throw sceneNotFound(scene.id);
  return updated;
}

export type OrderTourScenesDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "listByListing" | "reorder">;
};

/**
 * Ordena las vistas de la propiedad: `sceneIds` debe traer todas, sin repetir
 * (`TOUR_ORDER_INVALID`). Devuelve las vistas en el orden nuevo.
 */
export async function orderTourScenes(
  deps: OrderTourScenesDeps,
  actor: Actor,
  input: { listingId: string; sceneIds: readonly string[] },
): Promise<TourScene[]> {
  const listing = await ownedListing(deps, actor, input.listingId);
  const scenes = await deps.tourScenes.listByListing(listing.id);
  const current = new Set(scenes.map((scene) => scene.id));
  const wanted = new Set(input.sceneIds);
  if (
    wanted.size !== input.sceneIds.length ||
    wanted.size !== current.size ||
    [...wanted].some((id) => !current.has(id))
  ) {
    throw new AppError(
      "TOUR_ORDER_INVALID",
      "El orden tiene que nombrar todas las vistas de la propiedad, una vez cada una",
    );
  }
  await deps.tourScenes.reorder(listing.id, input.sceneIds);
  return deps.tourScenes.listByListing(listing.id);
}

export type RemoveTourSceneDeps = Listings & {
  tourScenes: Pick<TourSceneRepository, "get" | "delete">;
  storage: Pick<MediaStorage, "delete">;
};

/**
 * Quita una vista: borra la fila y después su archivo de R2. Si R2 falla, la vista igual queda
 * quitada (`storageDeleted: false`): el archivo cae con la purga del prefijo del corredor.
 */
export async function removeTourScene(
  deps: RemoveTourSceneDeps,
  actor: Actor,
  input: { listingId: string; sceneId: string },
): Promise<{ scene: TourScene; storageDeleted: boolean }> {
  const listing = await ownedListing(deps, actor, input.listingId);
  const scene = await ownedScene(deps.tourScenes, listing, input.sceneId);
  const removed = await deps.tourScenes.delete(scene.id);
  if (removed === null) throw sceneNotFound(scene.id);
  try {
    await deps.storage.delete(removed.storagePath);
    return { scene: removed, storageDeleted: true };
  } catch {
    return { scene: removed, storageDeleted: false };
  }
}
