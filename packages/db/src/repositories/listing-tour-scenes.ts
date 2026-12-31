import {
  AppError,
  type TourScene,
  type TourSceneRepository,
  tourCameraSchema,
  tourSceneSchema,
} from "@agentsales/core";
import { and, asc, eq } from "drizzle-orm";
import type { SchemaDatabase } from "../client.js";
import { isUniqueViolation, withDbErrors } from "../errors.js";
import { listingTourScenes } from "../schema.js";

const UNIQUES = [
  "listing_tour_scenes_storage_path_unique",
  "listing_tour_scenes_listing_checksum_unique",
];

type Row = typeof listingTourScenes.$inferSelect;

/** Fila → vista. Una fila que no calza (editada a mano) es `TOUR_SCENE_ROW_INVALID`. */
function toScene(row: Row): TourScene {
  const camera = row.startCamera === null ? null : tourCameraSchema.safeParse(row.startCamera);
  const parsed = tourSceneSchema.safeParse({
    id: row.id,
    brokerId: row.brokerId,
    listingId: row.listingId,
    name: row.name,
    sortOrder: row.sortOrder,
    status: row.status,
    storagePath: row.storagePath,
    bytes: row.bytes,
    checksum: row.checksum,
    pointCount: row.pointCount,
    startCamera: camera === null ? null : camera.success ? camera.data : row.startCamera,
    flip: row.flip,
    createdAt: row.createdAt,
  });
  if (!parsed.success) {
    throw new AppError("TOUR_SCENE_ROW_INVALID", `La vista 3D ${row.id} no es válida`, {
      details: { id: row.id, issues: parsed.error.issues },
    });
  }
  return parsed.data;
}

/** `TourSceneRepository` sobre Drizzle: `listing_tour_scenes` (migración 0032, spec F13 §4.5). */
export function createTourSceneRepository(db: SchemaDatabase): TourSceneRepository {
  const one = (rows: Row[]) => (rows[0] === undefined ? null : toScene(rows[0]));
  return {
    listByListing(listingId) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(listingTourScenes)
          .where(eq(listingTourScenes.listingId, listingId))
          .orderBy(
            asc(listingTourScenes.sortOrder),
            asc(listingTourScenes.createdAt),
            asc(listingTourScenes.id),
          );
        return rows.map(toScene);
      });
    },

    get(id) {
      return withDbErrors(async () =>
        one(await db.select().from(listingTourScenes).where(eq(listingTourScenes.id, id))),
      );
    },

    findByChecksum(listingId, checksum) {
      return withDbErrors(async () =>
        one(
          await db
            .select()
            .from(listingTourScenes)
            .where(
              and(
                eq(listingTourScenes.listingId, listingId),
                eq(listingTourScenes.checksum, checksum),
              ),
            ),
        ),
      );
    },

    async create(scene) {
      try {
        return await withDbErrors(async () => {
          const [row] = await db
            .insert(listingTourScenes)
            .values({ ...scene, status: "pending" })
            .returning();
          if (row === undefined) throw new Error("INSERT sin fila");
          return toScene(row);
        });
      } catch (error) {
        if (UNIQUES.some((name) => isUniqueViolation(error, name))) {
          throw new AppError("TOUR_SCENE_CONFLICT", "Esa vista del recorrido 3D ya existe", {
            cause: error,
          });
        }
        throw error;
      }
    },

    markReady(id, pointCount) {
      return withDbErrors(async () =>
        one(
          await db
            .update(listingTourScenes)
            .set({ status: "ready", pointCount })
            .where(eq(listingTourScenes.id, id))
            .returning(),
        ),
      );
    },

    update(id, patch) {
      return withDbErrors(async () => {
        const values = {
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.startCamera === undefined ? {} : { startCamera: patch.startCamera }),
          ...(patch.flip === undefined ? {} : { flip: patch.flip }),
        };
        if (Object.keys(values).length === 0) {
          return one(await db.select().from(listingTourScenes).where(eq(listingTourScenes.id, id)));
        }
        return one(
          await db
            .update(listingTourScenes)
            .set(values)
            .where(eq(listingTourScenes.id, id))
            .returning(),
        );
      });
    },

    reorder(listingId, ids) {
      return withDbErrors(() =>
        db.transaction(async (tx) => {
          const rows = await tx
            .select({ id: listingTourScenes.id })
            .from(listingTourScenes)
            .where(eq(listingTourScenes.listingId, listingId))
            .for("update");
          const current = new Set(rows.map((row) => row.id));
          if (
            ids.length !== current.size ||
            new Set(ids).size !== ids.length ||
            ids.some((id) => !current.has(id))
          ) {
            throw new AppError(
              "TOUR_ORDER_INVALID",
              "El orden tiene que nombrar todas las vistas de la propiedad, una vez cada una",
            );
          }
          for (const [index, id] of ids.entries()) {
            await tx
              .update(listingTourScenes)
              .set({ sortOrder: index })
              .where(eq(listingTourScenes.id, id));
          }
        }),
      );
    },

    delete(id) {
      return withDbErrors(async () =>
        one(await db.delete(listingTourScenes).where(eq(listingTourScenes.id, id)).returning()),
      );
    },
  };
}
