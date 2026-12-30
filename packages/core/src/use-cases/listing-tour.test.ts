import { describe, expect, it } from "vitest";
import type { BrokerData } from "../broker.js";
import { isAppError } from "../errors.js";
import type { NewListing } from "../ports/listing-repository.js";
import {
  createInMemoryBrokerRepository,
  createInMemoryListingRepository,
  createInMemoryTourSceneRepository,
  syntheticSpzBytes,
} from "../testing/index.js";
import { TOUR_SCENE } from "../tour-scene.js";
import {
  completeTourScene,
  listTourScenes,
  orderTourScenes,
  removeTourScene,
  requestTourSceneUpload,
  updateTourScene,
} from "./listing-tour.js";

// F13-T18 (spec F13 §4.5): las vistas del recorrido 3D propio de una propiedad.

const ADMIN = { role: "admin" as const, brokerId: null };
const brokerUser = (brokerId: string) => ({ role: "broker" as const, brokerId });

const brokerData = (slug: string): BrokerData => ({
  slug,
  name: `Persona ${slug}`,
  brandName: `Marca ${slug}`,
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp: null,
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
});

const newListing = (brokerId: string): NewListing => ({
  brokerId,
  externalRef: "P1",
  category: "real_estate",
  source: "xlsx",
  operation: "sale",
  propertyType: "Casa",
  region: "Metropolitana",
  comuna: "Paine",
  address: null,
  unitNumber: null,
  showExactAddress: false,
  priceAmount: 5800,
  priceCurrency: "UF",
  highlights: null,
  internalNotes: null,
  attributes: {},
  sourceHash: "hash",
});

const SHA = (char: string) => char.repeat(64);

async function setup() {
  const listings = createInMemoryListingRepository();
  const brokers = createInMemoryBrokerRepository();
  const tourScenes = createInMemoryTourSceneRepository();
  const objects = new Map<string, number>();
  const deleted: string[] = [];
  const heads = new Map<string, Uint8Array | null>();
  let failDelete = false;
  const storage = {
    signedUploadUrl: async (
      path: string,
      options: { contentLength: number; sha256?: string; ttlSeconds: number },
    ) => ({
      url: `https://r2.test/put/${path}?len=${options.contentLength}&sha=${options.sha256}&ttl=${options.ttlSeconds}`,
      headers: { "content-type": "application/octet-stream" },
    }),
    signedReadUrl: async (path: string, ttl?: number) => `https://r2.test/${path}?ttl=${ttl}`,
    head: async (path: string) => {
      const size = objects.get(path);
      return size === undefined ? null : { size, contentType: undefined };
    },
    delete: async (path: string) => {
      if (failDelete) throw new Error("R2 caído");
      deleted.push(path);
      objects.delete(path);
    },
  };
  const readHead = async (path: string) => heads.get(path) ?? null;
  const mine = await brokers.create(brokerData("mio"));
  const other = await brokers.create(brokerData("otro"));
  const listing = await listings.create(newListing(mine.id));
  const deps = { listings, tourScenes, storage, readHead };
  return {
    deps,
    tourScenes,
    objects,
    heads,
    deleted,
    mine,
    other,
    listing,
    failDeletes: () => {
      failDelete = true;
    },
  };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return isAppError(error) ? error.code : String(error);
  }
  return "sin error";
};

/** Sube y completa una vista de prueba (el objeto llega a R2 con una cabecera válida). */
async function readyScene(s: Awaited<ReturnType<typeof setup>>, name: string, char: string) {
  const { scene } = await requestTourSceneUpload(s.deps, ADMIN, {
    listingId: s.listing.id,
    name,
    size: 100,
    sha256: SHA(char),
  });
  s.objects.set(scene.storagePath, 100);
  s.heads.set(scene.storagePath, syntheticSpzBytes({ pointCount: 500 }));
  return completeTourScene(s.deps, ADMIN, { listingId: s.listing.id, sceneId: scene.id });
}

describe("requestTourSceneUpload", () => {
  it("crea una vista pendiente y firma el PUT con su tamaño, su sha256 y 1 hora", async () => {
    const s = await setup();
    const { scene, upload } = await requestTourSceneUpload(s.deps, brokerUser(s.mine.id), {
      listingId: s.listing.id,
      name: "  Exterior ",
      size: 1234,
      sha256: SHA("A"),
    });
    expect(scene).toMatchObject({
      name: "Exterior",
      status: "pending",
      bytes: 1234,
      checksum: SHA("a"),
      sortOrder: 0,
      pointCount: null,
      storagePath: `brokers/${s.mine.id}/listings/${s.listing.id}/tour/${SHA("a")}.spz`,
    });
    expect(upload?.url).toContain(`len=1234&sha=${SHA("a")}&ttl=3600`);
  });

  it("el mismo archivo es la misma vista: firma otra vez si sigue pendiente; nada si está lista", async () => {
    const s = await setup();
    const first = await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Exterior",
      size: 100,
      sha256: SHA("a"),
    });
    const again = await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Otra",
      size: 100,
      sha256: SHA("a"),
    });
    expect(again.scene.id).toBe(first.scene.id);
    expect(again.upload).not.toBeNull();
    await readyScene(s, "Exterior", "a");
    const ready = await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Exterior",
      size: 100,
      sha256: SHA("a"),
    });
    expect(ready.upload).toBeNull();
    expect(s.tourScenes.all()).toHaveLength(1);
  });

  it("valida nombre, tamaño, sha256 y cámara, y el tope de 60 MB y de vistas", async () => {
    const s = await setup();
    const base = { listingId: s.listing.id, name: "Exterior", size: 100, sha256: SHA("a") };
    expect(await codeOf(requestTourSceneUpload(s.deps, ADMIN, { ...base, name: " " }))).toBe(
      "TOUR_SCENE_INVALID",
    );
    expect(await codeOf(requestTourSceneUpload(s.deps, ADMIN, { ...base, size: 0 }))).toBe(
      "TOUR_SCENE_INVALID",
    );
    expect(await codeOf(requestTourSceneUpload(s.deps, ADMIN, { ...base, sha256: "xyz" }))).toBe(
      "TOUR_SCENE_INVALID",
    );
    expect(
      await codeOf(
        requestTourSceneUpload(s.deps, ADMIN, {
          ...base,
          startCamera: { position: [1, 1, 1], target: [1, 1, 1] },
        }),
      ),
    ).toBe("TOUR_SCENE_INVALID");
    expect(
      await codeOf(
        requestTourSceneUpload(s.deps, ADMIN, { ...base, size: TOUR_SCENE.maxBytes + 1 }),
      ),
    ).toBe("TOUR_SCENE_TOO_LARGE");
    for (let index = 0; index < TOUR_SCENE.maxScenes; index++) {
      await requestTourSceneUpload(s.deps, ADMIN, { ...base, sha256: SHA(index.toString(16)) });
    }
    expect(await codeOf(requestTourSceneUpload(s.deps, ADMIN, { ...base, sha256: SHA("f") }))).toBe(
      "TOUR_SCENES_LIMIT",
    );
  });

  it("la propiedad de otro corredor no existe", async () => {
    const s = await setup();
    expect(
      await codeOf(
        requestTourSceneUpload(s.deps, brokerUser(s.other.id), {
          listingId: s.listing.id,
          name: "Exterior",
          size: 100,
          sha256: SHA("a"),
        }),
      ),
    ).toBe("LISTING_NOT_FOUND");
  });
});

describe("completeTourScene", () => {
  it("con el objeto completo y una cabecera SPZ, la deja lista con sus puntos", async () => {
    const s = await setup();
    const scene = await readyScene(s, "Exterior", "a");
    expect(scene).toMatchObject({ status: "ready", pointCount: 500 });
  });

  it("sin el objeto (o con otro tamaño) responde TOUR_SCENE_UPLOAD_MISSING y se puede reintentar", async () => {
    const s = await setup();
    const { scene } = await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Exterior",
      size: 100,
      sha256: SHA("a"),
    });
    const input = { listingId: s.listing.id, sceneId: scene.id };
    expect(await codeOf(completeTourScene(s.deps, ADMIN, input))).toBe("TOUR_SCENE_UPLOAD_MISSING");
    s.objects.set(scene.storagePath, 99);
    expect(await codeOf(completeTourScene(s.deps, ADMIN, input))).toBe("TOUR_SCENE_UPLOAD_MISSING");
    expect(s.deleted).toEqual([scene.storagePath]);
    expect(s.tourScenes.all()[0]?.status).toBe("pending");
  });

  it("si no es un SPZ, borra la vista y el objeto (TOUR_SCENE_FILE_INVALID)", async () => {
    const s = await setup();
    const { scene } = await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Exterior",
      size: 100,
      sha256: SHA("a"),
    });
    s.objects.set(scene.storagePath, 100);
    s.heads.set(scene.storagePath, new Uint8Array(32).fill(0x41));
    expect(
      await codeOf(
        completeTourScene(s.deps, ADMIN, { listingId: s.listing.id, sceneId: scene.id }),
      ),
    ).toBe("TOUR_SCENE_FILE_INVALID");
    expect(s.tourScenes.all()).toEqual([]);
    expect(s.deleted).toEqual([scene.storagePath]);
  });

  it("una vista de otra propiedad no existe", async () => {
    const s = await setup();
    expect(
      await codeOf(completeTourScene(s.deps, ADMIN, { listingId: s.listing.id, sceneId: "nada" })),
    ).toBe("TOUR_SCENE_NOT_FOUND");
  });
});

describe("listar, cambiar, ordenar y quitar", () => {
  it("lista en orden con la URL firmada solo de las listas", async () => {
    const s = await setup();
    await readyScene(s, "Exterior", "a");
    await requestTourSceneUpload(s.deps, ADMIN, {
      listingId: s.listing.id,
      name: "Living",
      size: 100,
      sha256: SHA("b"),
    });
    const scenes = await listTourScenes(s.deps, ADMIN, s.listing.id);
    expect(scenes.map((scene) => [scene.name, scene.status, scene.sortOrder])).toEqual([
      ["Exterior", "ready", 0],
      ["Living", "pending", 1],
    ]);
    expect(scenes[0]?.url).toMatch(/tour\/a+\.spz\?ttl=3600$/);
    expect(scenes[1]?.url).toBeNull();
  });

  it("cambia el nombre, la cámara (o la quita) y si se da vuelta", async () => {
    const s = await setup();
    const scene = await readyScene(s, "Exterior", "a");
    const input = { listingId: s.listing.id, sceneId: scene.id };
    const updated = await updateTourScene(s.deps, ADMIN, {
      ...input,
      name: "Jardín",
      startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
      flip: true,
    });
    expect(updated).toMatchObject({
      name: "Jardín",
      flip: true,
      startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
    });
    const cleared = await updateTourScene(s.deps, ADMIN, { ...input, startCamera: null });
    expect(cleared.startCamera).toBeNull();
    expect(cleared.name).toBe("Jardín");
    expect(await codeOf(updateTourScene(s.deps, ADMIN, { ...input, name: "" }))).toBe(
      "TOUR_SCENE_INVALID",
    );
  });

  it("ordena con todas las vistas una vez cada una", async () => {
    const s = await setup();
    const a = await readyScene(s, "Exterior", "a");
    const b = await readyScene(s, "Living", "b");
    const ordered = await orderTourScenes(s.deps, ADMIN, {
      listingId: s.listing.id,
      sceneIds: [b.id, a.id],
    });
    expect(ordered.map((scene) => scene.name)).toEqual(["Living", "Exterior"]);
    for (const sceneIds of [[a.id], [a.id, a.id], [a.id, "otra"]]) {
      expect(
        await codeOf(orderTourScenes(s.deps, ADMIN, { listingId: s.listing.id, sceneIds })),
      ).toBe("TOUR_ORDER_INVALID");
    }
  });

  it("quitar borra la vista y después su archivo; si R2 falla, igual queda quitada", async () => {
    const s = await setup();
    const a = await readyScene(s, "Exterior", "a");
    const b = await readyScene(s, "Living", "b");
    const removed = await removeTourScene(s.deps, ADMIN, {
      listingId: s.listing.id,
      sceneId: a.id,
    });
    expect(removed.storageDeleted).toBe(true);
    expect(s.deleted).toContain(a.storagePath);
    s.failDeletes();
    const again = await removeTourScene(s.deps, ADMIN, { listingId: s.listing.id, sceneId: b.id });
    expect(again.storageDeleted).toBe(false);
    expect(s.tourScenes.all()).toEqual([]);
    expect(
      await codeOf(removeTourScene(s.deps, ADMIN, { listingId: s.listing.id, sceneId: a.id })),
    ).toBe("TOUR_SCENE_NOT_FOUND");
  });
});
