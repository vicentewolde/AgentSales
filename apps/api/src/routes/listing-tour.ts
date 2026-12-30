import {
  completeTourScene,
  type ListingRepository,
  listTourScenes,
  type MediaStorage,
  orderTourScenes,
  removeTourScene,
  requestTourSceneUpload,
  type TourScene,
  type TourSceneHeadReader,
  type TourSceneRepository,
  updateTourScene,
} from "@agentsales/core";
import { Hono } from "hono";
import { type AppEnv, requireAuth } from "../auth.js";
import {
  idParamSchema,
  type TourSceneJson,
  type TourSceneResponse,
  type TourScenesResponse,
  type TourSceneUploadResponse,
  tourOrderBodySchema,
  tourSceneParamSchema,
  tourScenePatchBodySchema,
  tourSceneUploadBodySchema,
} from "../contracts/index.js";
import { validated } from "../validation.js";

export type ListingTourRoutesDeps = {
  listings: ListingRepository;
  tourScenes: TourSceneRepository;
  storage: Pick<MediaStorage, "signedUploadUrl" | "signedReadUrl" | "head" | "delete">;
  readTourSceneHead: TourSceneHeadReader;
};

/** Una vista para el panel y la CLI: sin la clave de R2 ni el sha256. */
function sceneJson(scene: TourScene, url: string | null = null): TourSceneJson {
  return {
    id: scene.id,
    name: scene.name,
    sortOrder: scene.sortOrder,
    status: scene.status,
    bytes: scene.bytes,
    pointCount: scene.pointCount,
    startCamera: scene.startCamera,
    flip: scene.flip,
    createdAt: scene.createdAt.toISOString(),
    url,
  };
}

/**
 * El recorrido 3D propio de una propiedad (spec F13 §4.5, ADR-0050), bajo `/listings`: pedir la
 * subida de una vista (URL prefirmada a R2), completarla (la API revisa la cabecera SPZ), listar,
 * cambiar, ordenar y quitar. Permiso: el de editar la propiedad (`listings.manage`, en core); lo
 * ajeno es 404.
 */
export function listingTourRoutes(deps: ListingTourRoutesDeps) {
  const coreDeps = { ...deps, readHead: deps.readTourSceneHead };
  const list = async (user: Parameters<typeof listTourScenes>[1], listingId: string) => {
    const scenes = await listTourScenes(coreDeps, user, listingId);
    const body: TourScenesResponse = {
      scenes: scenes.map((scene) => sceneJson(scene, scene.url)),
    };
    return body;
  };
  return new Hono<AppEnv>()
    .get("/:id/tour", validated("param", idParamSchema), async (c) => {
      return c.json(await list(requireAuth(c).user, c.req.valid("param").id), 200);
    })
    .post(
      "/:id/tour/scenes",
      validated("param", idParamSchema),
      validated("json", tourSceneUploadBodySchema),
      async (c) => {
        const { scene, upload } = await requestTourSceneUpload(coreDeps, requireAuth(c).user, {
          listingId: c.req.valid("param").id,
          ...c.req.valid("json"),
        });
        const body: TourSceneUploadResponse = { scene: sceneJson(scene), upload };
        return c.json(body, 201);
      },
    )
    .post(
      "/:id/tour/scenes/:sceneId/complete",
      validated("param", tourSceneParamSchema),
      async (c) => {
        const { id, sceneId } = c.req.valid("param");
        const scene = await completeTourScene(coreDeps, requireAuth(c).user, {
          listingId: id,
          sceneId,
        });
        const body: TourSceneResponse = { scene: sceneJson(scene) };
        return c.json(body, 200);
      },
    )
    .patch(
      "/:id/tour/scenes/:sceneId",
      validated("param", tourSceneParamSchema),
      validated("json", tourScenePatchBodySchema),
      async (c) => {
        const { id, sceneId } = c.req.valid("param");
        const scene = await updateTourScene(coreDeps, requireAuth(c).user, {
          listingId: id,
          sceneId,
          ...c.req.valid("json"),
        });
        const body: TourSceneResponse = { scene: sceneJson(scene) };
        return c.json(body, 200);
      },
    )
    .put(
      "/:id/tour/order",
      validated("param", idParamSchema),
      validated("json", tourOrderBodySchema),
      async (c) => {
        const { user } = requireAuth(c);
        const listingId = c.req.valid("param").id;
        await orderTourScenes(coreDeps, user, {
          listingId,
          sceneIds: c.req.valid("json").sceneIds,
        });
        return c.json(await list(user, listingId), 200);
      },
    )
    .delete("/:id/tour/scenes/:sceneId", validated("param", tourSceneParamSchema), async (c) => {
      const { id, sceneId } = c.req.valid("param");
      await removeTourScene(coreDeps, requireAuth(c).user, { listingId: id, sceneId });
      return c.body(null, 204);
    });
}
