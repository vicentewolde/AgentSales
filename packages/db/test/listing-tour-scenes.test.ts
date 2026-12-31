import { randomUUID } from "node:crypto";
import {
  type BrokerRepository,
  isAppError,
  type ListingRepository,
  type NewTourScene,
  type TourSceneRepository,
} from "@agentsales/core";
import {
  createInMemoryBrokerRepository,
  createInMemoryListingRepository,
  createInMemoryTourSceneRepository,
} from "@agentsales/core/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createBrokerRepository } from "../src/repositories/brokers.js";
import { createTourSceneRepository } from "../src/repositories/listing-tour-scenes.js";
import { createListingRepository } from "../src/repositories/listings.js";
import { brokerData, newListing } from "./import-repositories.contract.js";
import { createTestDatabase, type TestDatabase } from "./pglite.js";

// F13-T18 (spec F13 §4.5): las vistas del recorrido 3D, igual en memoria y en PGlite.

type Repos = {
  brokers: BrokerRepository;
  listings: ListingRepository;
  scenes: TourSceneRepository;
};

let sequence = 0;
const unique = (prefix: string) => `${prefix}-${++sequence}`;

const databases: TestDatabase[] = [];
afterAll(async () => {
  await Promise.all(databases.map((database) => database.close()));
});

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return isAppError(error) ? error.code : String(error);
  }
  return "sin error";
};

function contract(name: string, make: () => Promise<Repos>) {
  describe(`TourSceneRepository (${name})`, () => {
    const seed = async (repos: Repos) => {
      const broker = await repos.brokers.create(brokerData(unique("tour")));
      const listing = await repos.listings.create(newListing(broker.id, unique("P")));
      const scene = (checksum: string, sortOrder: number, name = "Exterior"): NewTourScene => ({
        brokerId: broker.id,
        listingId: listing.id,
        name,
        sortOrder,
        storagePath: `brokers/${broker.id}/listings/${listing.id}/tour/${checksum}.spz`,
        bytes: 1234,
        checksum,
        startCamera: null,
        flip: false,
      });
      return { listingId: listing.id, scene };
    };

    it("crea pendiente, la encuentra por id y por sha256, y la deja lista con sus puntos", async () => {
      const repos = await make();
      const { listingId, scene } = await seed(repos);
      const created = await repos.scenes.create({
        ...scene("a".repeat(64), 0),
        startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
      });
      expect(created).toMatchObject({
        status: "pending",
        pointCount: null,
        bytes: 1234,
        startCamera: { position: [0, 1.5, 0], target: [-3.9, -0.3, -4.6] },
      });
      expect(await repos.scenes.get(created.id)).toEqual(created);
      expect(await repos.scenes.findByChecksum(listingId, "a".repeat(64))).toEqual(created);
      expect(await repos.scenes.findByChecksum(listingId, "b".repeat(64))).toBeNull();
      const ready = await repos.scenes.markReady(created.id, 432_620);
      expect(ready).toMatchObject({ status: "ready", pointCount: 432_620 });
      expect(await repos.scenes.markReady(randomUUID(), 1)).toBeNull();
    });

    it("el mismo archivo en la misma propiedad es TOUR_SCENE_CONFLICT", async () => {
      const repos = await make();
      const { scene } = await seed(repos);
      await repos.scenes.create(scene("c".repeat(64), 0));
      expect(await codeOf(repos.scenes.create(scene("c".repeat(64), 1)))).toBe(
        "TOUR_SCENE_CONFLICT",
      );
    });

    it("cambia, ordena y borra", async () => {
      const repos = await make();
      const { listingId, scene } = await seed(repos);
      const a = await repos.scenes.create(scene("d".repeat(64), 0, "Exterior"));
      const b = await repos.scenes.create(scene("e".repeat(64), 1, "Living"));
      const updated = await repos.scenes.update(a.id, {
        name: "Jardín",
        flip: true,
        startCamera: { position: [1, 2, 3], target: [0, 0, 0] },
      });
      expect(updated).toMatchObject({ name: "Jardín", flip: true });
      expect((await repos.scenes.update(a.id, { startCamera: null }))?.startCamera).toBeNull();
      expect((await repos.scenes.update(a.id, {}))?.name).toBe("Jardín");
      await repos.scenes.reorder(listingId, [b.id, a.id]);
      expect((await repos.scenes.listByListing(listingId)).map((s) => s.name)).toEqual([
        "Living",
        "Jardín",
      ]);
      expect(await codeOf(repos.scenes.reorder(listingId, [a.id]))).toBe("TOUR_ORDER_INVALID");
      expect((await repos.scenes.delete(a.id))?.id).toBe(a.id);
      expect(await repos.scenes.delete(a.id)).toBeNull();
      expect((await repos.scenes.listByListing(listingId)).map((s) => s.id)).toEqual([b.id]);
    });
  });
}

contract("memoria", async () => ({
  brokers: createInMemoryBrokerRepository(),
  listings: createInMemoryListingRepository({ nextId: randomUUID }),
  scenes: createInMemoryTourSceneRepository({ newId: randomUUID }),
}));

let shared: TestDatabase | undefined;
const pglite = async () => {
  if (shared === undefined) {
    shared = await createTestDatabase();
    databases.push(shared);
  }
  return shared;
};

contract("Drizzle sobre PGlite", async () => {
  const { db } = await pglite();
  return {
    brokers: createBrokerRepository(db),
    listings: createListingRepository(db),
    scenes: createTourSceneRepository(db),
  };
});

describe("migración 0032 (PGlite)", () => {
  it("los CHECK rechazan un estado o un nombre fuera de rango aunque no pase por core", async () => {
    const { db } = await pglite();
    const broker = await createBrokerRepository(db).create(brokerData(unique("check")));
    const { id } = await createListingRepository(db).create(newListing(broker.id, unique("P")));
    const insert = (status: string, name: string) =>
      db.execute(
        sql`INSERT INTO listing_tour_scenes (broker_id, listing_id, name, status, storage_path, bytes, checksum)
            VALUES (${broker.id}, ${id}, ${name}, ${status}, ${unique("ruta")}, 1, ${unique("sha")})`,
      );
    await expect(insert("otro", "Exterior")).rejects.toThrow();
    await expect(insert("ready", "")).rejects.toThrow();
    await expect(insert("ready", "Exterior")).resolves.toBeDefined();
  });
});
