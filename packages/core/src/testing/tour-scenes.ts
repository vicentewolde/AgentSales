import { AppError } from "../errors.js";
import type { TourSceneRepository } from "../ports/tour-scene-repository.js";
import type { TourScene } from "../tour-scene.js";
import { structuredCopy } from "./copy.js";

/** Las vistas del recorrido 3D en memoria (spec F13 §4.5), con los mismos únicos que la base. */
export function createInMemoryTourSceneRepository(
  options: { newId?: () => string; now?: () => Date } = {},
): TourSceneRepository & { all(): TourScene[] } {
  const scenes = new Map<string, TourScene>();
  let counter = 0;
  const newId = options.newId ?? (() => `scene-${++counter}`);
  const now = options.now ?? (() => new Date());
  const ordered = (listingId: string) =>
    [...scenes.values()]
      .filter((scene) => scene.listingId === listingId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.getTime() - b.createdAt.getTime());
  return {
    all: () => structuredCopy([...scenes.values()]),
    async listByListing(listingId) {
      return structuredCopy(ordered(listingId));
    },
    async get(id) {
      const scene = scenes.get(id);
      return scene === undefined ? null : structuredCopy(scene);
    },
    async findByChecksum(listingId, checksum) {
      const scene = [...scenes.values()].find(
        (other) => other.listingId === listingId && other.checksum === checksum,
      );
      return scene === undefined ? null : structuredCopy(scene);
    },
    async create(input) {
      const clash = [...scenes.values()].some(
        (other) =>
          other.storagePath === input.storagePath ||
          (other.listingId === input.listingId && other.checksum === input.checksum),
      );
      if (clash) throw new AppError("TOUR_SCENE_CONFLICT", "Esa vista ya existe");
      const scene: TourScene = {
        ...structuredCopy(input),
        id: newId(),
        status: "pending",
        pointCount: null,
        createdAt: now(),
      };
      scenes.set(scene.id, scene);
      return structuredCopy(scene);
    },
    async markReady(id, pointCount) {
      const scene = scenes.get(id);
      if (scene === undefined) return null;
      Object.assign(scene, { status: "ready", pointCount });
      return structuredCopy(scene);
    },
    async update(id, patch) {
      const scene = scenes.get(id);
      if (scene === undefined) return null;
      Object.assign(scene, structuredCopy(patch));
      return structuredCopy(scene);
    },
    async reorder(listingId, ids) {
      const current = ordered(listingId).map((scene) => scene.id);
      if (ids.length !== current.length || ids.some((id) => !current.includes(id))) {
        throw new AppError("TOUR_ORDER_INVALID", "El orden no calza con las vistas");
      }
      ids.forEach((id, index) => {
        const scene = scenes.get(id);
        if (scene !== undefined) scene.sortOrder = index;
      });
    },
    async delete(id) {
      const scene = scenes.get(id);
      if (scene === undefined) return null;
      scenes.delete(id);
      return structuredCopy(scene);
    },
  };
}

/**
 * Los primeros bytes de un SPZ **descomprimido** inventado (spec F13 §4.5): `NGSP`, la versión, los
 * puntos, el grado de armónicos y relleno. Las pruebas de la API y la CLI lo comprimen con gzip.
 */
export function syntheticSpzBytes(
  options: { version?: number; pointCount?: number; shDegree?: number; extraBytes?: number } = {},
): Uint8Array {
  const bytes = new Uint8Array(16 + (options.extraBytes ?? 64));
  bytes.set([0x4e, 0x47, 0x53, 0x50]);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, options.version ?? 2, true);
  view.setUint32(8, options.pointCount ?? 1000, true);
  view.setUint8(12, options.shDegree ?? 0);
  view.setUint8(13, 12);
  return bytes;
}
