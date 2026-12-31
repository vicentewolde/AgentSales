import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { BrokerData, NewListing } from "@agentsales/core";
import { type InMemoryMediaStorage, syntheticSpzBytes } from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  errorBodySchema,
  publicListingResponseSchema,
  tourSceneResponseSchema,
  tourScenesResponseSchema,
  tourSceneUploadResponseSchema,
} from "../contracts/index.js";
import { TEST_ADMIN_TOKEN, testAuth, testDeps } from "../testing/index.js";

// F13-T19 (spec F13 §4.5, ADR-0050): el recorrido 3D propio por la API, con un SPZ inventado.

const BROKER_TOKEN = "token-del-corredor-con-recorrido";

const brokerData = (slug: string): BrokerData => ({
  slug,
  name: `Persona ${slug}`,
  brandName: `Marca ${slug}`,
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp: "+56 9 1111 2222",
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
});

const newListing = (brokerId: string, ref: string): NewListing => ({
  brokerId,
  externalRef: ref,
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

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const spzFile = (pointCount = 1500) =>
  new Uint8Array(gzipSync(syntheticSpzBytes({ pointCount, extraBytes: 5000 })));

async function setup() {
  const auth = testAuth();
  const deps = testDeps();
  deps.auth = { ...auth, brokers: deps.brokers };
  const storage = deps.storage as InMemoryMediaStorage;
  const app = createApp(deps);
  const mine = await deps.brokers.create(brokerData("mio"));
  const theirs = await deps.brokers.create(brokerData("ajeno"));
  const listing = await deps.listings.create(newListing(mine.id, "P1"));
  await deps.listings.promoteToReady(listing.id);
  const foreign = await deps.listings.create(newListing(theirs.id, "A1"));
  const user = auth.repos.seed.user({
    email: "corredor-recorrido@ejemplo.cl",
    name: "Corredor",
    role: "broker",
    brokerId: mine.id,
  });
  auth.repos.seed.session({
    userId: user.id,
    tokenHash: auth.tokens.hash(BROKER_TOKEN),
    client: "panel",
  });
  const call = (method: string, path: string, body?: unknown, token = TEST_ADMIN_TOKEN) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Pide la subida, «sube» a R2 y completa: lo que hacen la CLI y el panel. */
  const addScene = async (name: string, file: Uint8Array, listingId = listing.id) => {
    const requested = await call("POST", `/listings/${listingId}/tour/scenes`, {
      name,
      size: file.byteLength,
      sha256: sha256(file),
    });
    expect(requested.status).toBe(201);
    const { scene, upload } = tourSceneUploadResponseSchema.parse(await requested.json());
    if (upload !== null) await storage.receiveUpload(upload.url, upload.headers, file);
    return {
      scene,
      complete: () => call("POST", `/listings/${listingId}/tour/scenes/${scene.id}/complete`),
    };
  };
  return { deps, app, storage, listing, foreign, call, addScene };
}

describe("recorrido 3D (F13-T19)", () => {
  it("sube, completa (lee la cabecera SPZ), lista y lo muestra en la página pública", async () => {
    const s = await setup();
    const { scene, complete } = await s.addScene("Exterior", spzFile(432_620));
    expect(scene.status).toBe("pending");
    const done = await complete();
    expect(done.status).toBe(200);
    expect(tourSceneResponseSchema.parse(await done.json()).scene).toMatchObject({
      status: "ready",
      pointCount: 432_620,
    });
    const listed = tourScenesResponseSchema.parse(
      await (await s.call("GET", `/listings/${s.listing.id}/tour`)).json(),
    );
    expect(listed.scenes).toHaveLength(1);
    expect(listed.scenes[0]?.url).toContain("/tour/");
    expect(JSON.stringify(listed)).not.toContain("storagePath");

    await s.call("PUT", `/listings/${s.listing.id}/page`, { enabled: true });
    const page = publicListingResponseSchema.parse(
      await (await s.app.request("/public/listings/casa-paine")).json(),
    );
    if (!page.available) throw new Error("debería estar disponible");
    expect(page.tour3d).toEqual([
      {
        id: scene.id,
        name: "Exterior",
        url: expect.stringContaining(".spz"),
        startCamera: null,
        flip: false,
      },
    ]);
  });

  it("un archivo que no es SPZ se borra al completar (400) y uno grande se rechaza antes (413)", async () => {
    const s = await setup();
    const fake = new Uint8Array(
      gzipSync(new TextEncoder().encode("hola, no soy un escaneo".repeat(10))),
    );
    const { complete } = await s.addScene("Falso", fake);
    const response = await complete();
    expect(response.status).toBe(400);
    expect(errorBodySchema.parse(await response.json()).error.code).toBe("TOUR_SCENE_FILE_INVALID");
    expect([...s.storage.objects.keys()].filter((key) => key.endsWith(".spz"))).toEqual([]);
    const big = await s.call("POST", `/listings/${s.listing.id}/tour/scenes`, {
      name: "Grande",
      size: 61 * 1024 * 1024,
      sha256: "a".repeat(64),
    });
    expect(big.status).toBe(413);
    expect(errorBodySchema.parse(await big.json()).error.code).toBe("TOUR_SCENE_TOO_LARGE");
  });

  it("completar sin haber subido es 409 TOUR_SCENE_UPLOAD_MISSING", async () => {
    const s = await setup();
    const file = spzFile();
    const requested = await s.call("POST", `/listings/${s.listing.id}/tour/scenes`, {
      name: "Exterior",
      size: file.byteLength,
      sha256: sha256(file),
    });
    const { scene } = tourSceneUploadResponseSchema.parse(await requested.json());
    const response = await s.call(
      "POST",
      `/listings/${s.listing.id}/tour/scenes/${scene.id}/complete`,
    );
    expect(response.status).toBe(409);
    expect(errorBodySchema.parse(await response.json()).error.code).toBe(
      "TOUR_SCENE_UPLOAD_MISSING",
    );
  });

  it("cambia el nombre y la cámara, ordena y quita (y borra el archivo de R2)", async () => {
    const s = await setup();
    const a = await s.addScene("Exterior", spzFile(10));
    await a.complete();
    const b = await s.addScene("Living", spzFile(20));
    await b.complete();
    const patched = await s.call("PATCH", `/listings/${s.listing.id}/tour/scenes/${a.scene.id}`, {
      name: "Jardín",
      startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
      flip: true,
    });
    expect(patched.status).toBe(200);
    expect(tourSceneResponseSchema.parse(await patched.json()).scene).toMatchObject({
      name: "Jardín",
      flip: true,
      startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
    });
    const badCamera = await s.call("PATCH", `/listings/${s.listing.id}/tour/scenes/${a.scene.id}`, {
      startCamera: { position: [1, 1, 1], target: [1, 1, 1] },
    });
    expect(badCamera.status).toBe(400);
    const ordered = await s.call("PUT", `/listings/${s.listing.id}/tour/order`, {
      sceneIds: [b.scene.id, a.scene.id],
    });
    expect(tourScenesResponseSchema.parse(await ordered.json()).scenes.map((x) => x.name)).toEqual([
      "Living",
      "Jardín",
    ]);
    const before = s.storage.objects.size;
    expect(
      (await s.call("DELETE", `/listings/${s.listing.id}/tour/scenes/${a.scene.id}`)).status,
    ).toBe(204);
    expect(s.storage.objects.size).toBe(before - 1);
    expect(
      (await s.call("DELETE", `/listings/${s.listing.id}/tour/scenes/${a.scene.id}`)).status,
    ).toBe(404);
  });

  it("el corredor maneja lo suyo; lo de otro corredor es 404; sin sesión, 401", async () => {
    const s = await setup();
    const body = { name: "Exterior", size: 100, sha256: "b".repeat(64) };
    expect(
      (await s.call("POST", `/listings/${s.listing.id}/tour/scenes`, body, BROKER_TOKEN)).status,
    ).toBe(201);
    expect(
      (await s.call("POST", `/listings/${s.foreign.id}/tour/scenes`, body, BROKER_TOKEN)).status,
    ).toBe(404);
    expect(
      (await s.call("GET", `/listings/${s.foreign.id}/tour`, undefined, BROKER_TOKEN)).status,
    ).toBe(404);
    expect((await s.app.request(`/listings/${s.listing.id}/tour`)).status).toBe(401);
  });
});
