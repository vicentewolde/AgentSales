import { randomUUID } from "node:crypto";
import {
  type BrokerRepository,
  EMPTY_LISTING_PAGE,
  isAppError,
  type ListingPageRepository,
  type ListingRepository,
} from "@agentsales/core";
import {
  createInMemoryBrokerRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
} from "@agentsales/core/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createBrokerRepository } from "../src/repositories/brokers.js";
import { createListingPageRepository } from "../src/repositories/listing-pages.js";
import { createListingRepository } from "../src/repositories/listings.js";
import { brokerData, newListing } from "./import-repositories.contract.js";
import { createTestDatabase, type TestDatabase } from "./pglite.js";

// F13-T02 (spec F13 §4.3): las columnas de la página pública, igual en memoria y en PGlite.

type Repos = {
  brokers: BrokerRepository;
  listings: ListingRepository;
  pages: ListingPageRepository;
  missingId: string;
};

let sequence = 0;
const unique = (prefix: string) => `${prefix}-${++sequence}`;

const databases: TestDatabase[] = [];
afterAll(async () => {
  await Promise.all(databases.map((database) => database.close()));
});

function contract(name: string, make: () => Promise<Repos>) {
  describe(`ListingPageRepository (${name})`, () => {
    const seed = async (repos: Repos) => {
      const broker = await repos.brokers.create(brokerData(unique("pagina")));
      return (await repos.listings.create(newListing(broker.id, unique("P")))).id;
    };

    it("una propiedad nace con la página apagada y vacía; una que no existe es null", async () => {
      const repos = await make();
      const id = await seed(repos);
      expect(await repos.pages.get(id)).toEqual(EMPTY_LISTING_PAGE);
      expect(await repos.pages.get(repos.missingId)).toBeNull();
      expect(await repos.pages.set(repos.missingId, EMPTY_LISTING_PAGE)).toBeNull();
    });

    it("guarda la página, la encuentra por su nombre con la propiedad, y lista por prefijo", async () => {
      const repos = await make();
      const id = await seed(repos);
      const slug = unique("casa-nunoa");
      const page = {
        enabled: true,
        slug,
        tourUrl: "https://tour.example.com/x",
        aerialMediaId: null,
        area: { lat: -33.457, lng: -70.612, radiusM: 500 },
      };
      expect(await repos.pages.set(id, page)).toEqual(page);
      expect(await repos.pages.get(id)).toEqual(page);
      const found = await repos.pages.findBySlug(slug);
      expect(found?.listing.id).toBe(id);
      expect(found?.page).toEqual(page);
      expect(await repos.pages.findBySlug(unique("no-existe"))).toBeNull();
      const other = await seed(repos);
      await repos.pages.set(other, { ...EMPTY_LISTING_PAGE, slug: `${slug}-2` });
      expect(await repos.pages.slugsWithPrefix(slug)).toEqual([slug, `${slug}-2`]);
    });

    it("un nombre en uso por otra propiedad es LISTING_PAGE_SLUG_TAKEN", async () => {
      const repos = await make();
      const slug = unique("tomado");
      const first = await seed(repos);
      const second = await seed(repos);
      await repos.pages.set(first, { ...EMPTY_LISTING_PAGE, slug });
      // La misma propiedad puede volver a guardar su nombre.
      await repos.pages.set(first, { ...EMPTY_LISTING_PAGE, enabled: true, slug });
      const error = await repos.pages.set(second, { ...EMPTY_LISTING_PAGE, slug }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(isAppError(error) && error.code).toBe("LISTING_PAGE_SLUG_TAKEN");
    });
  });
}

contract("memoria", async () => {
  const listings = createInMemoryListingRepository({ nextId: randomUUID });
  return {
    brokers: createInMemoryBrokerRepository(),
    listings,
    pages: createInMemoryListingPageRepository({ listings }),
    missingId: randomUUID(),
  };
});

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
    pages: createListingPageRepository(db),
    missingId: randomUUID(),
  };
});

describe("migración 0031 (PGlite)", () => {
  it("el CHECK rechaza un nombre con otro formato aunque no pase por core", async () => {
    const { db } = await pglite();
    const broker = await createBrokerRepository(db).create(brokerData(unique("check")));
    const { id } = await createListingRepository(db).create(newListing(broker.id, unique("P")));
    await expect(
      db.execute(sql`UPDATE listings SET page_slug = 'Con Espacios' WHERE id = ${id}`),
    ).rejects.toThrow();
  });
});
