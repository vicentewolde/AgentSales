import { describe, expect, it } from "vitest";
import type { BrokerData } from "../broker.js";
import { isAppError } from "../errors.js";
import type { NewListing } from "../ports/listing-repository.js";
import {
  createInMemoryBrokerRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryMediaRepository,
  createInMemoryTourSceneRepository,
} from "../testing/index.js";
import { getListingPage, getPublicListing, setListingPage } from "./listing-page.js";

// F13-T01 (spec F13 §4.2): encender, apagar y ajustar la página, y lo que ve quien abre el enlace.

const ADMIN = { role: "admin" as const, brokerId: null };
const brokerUser = (brokerId: string) => ({ role: "broker" as const, brokerId });

const brokerData = (slug: string, whatsapp: string | null): BrokerData => ({
  slug,
  name: `Persona ${slug}`,
  brandName: `Marca ${slug}`,
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp,
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
});

const newListing = (
  brokerId: string,
  ref: string,
  extra: Partial<NewListing> = {},
): NewListing => ({
  brokerId,
  externalRef: ref,
  category: "real_estate",
  source: "xlsx",
  operation: "sale",
  propertyType: "Casa",
  region: "Metropolitana",
  comuna: "Paine",
  address: "Camino Inventado 100",
  unitNumber: "Casa 7",
  showExactAddress: false,
  priceAmount: 5800,
  priceCurrency: "UF",
  highlights: "Vista a los cerros",
  internalNotes: "Nota privada inventada",
  attributes: { dormitorios: 4 },
  sourceHash: "hash",
  ...extra,
});

async function setup() {
  const listings = createInMemoryListingRepository();
  const brokers = createInMemoryBrokerRepository();
  const media = createInMemoryMediaRepository();
  const listingPages = createInMemoryListingPageRepository({ listings });
  const signed: string[] = [];
  const storage = {
    signedReadUrl: async (path: string, ttl?: number) => {
      signed.push(path);
      return `https://r2.test/${path}?ttl=${ttl ?? "def"}`;
    },
  };
  const mine = await brokers.create(brokerData("mio", "+56 9 1111 2222"));
  const mute = await brokers.create(brokerData("sin-whatsapp", null));
  const listing = await listings.create(newListing(mine.id, "P1"));
  await listings.promoteToReady(listing.id);
  const tourScenes = createInMemoryTourSceneRepository();
  const deps = { listings, listingPages, brokers, media, tourScenes, storage };
  return { deps, listings, media, tourScenes, mine, mute, listing, signed };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error("no lanzó");
};

describe("setListingPage", () => {
  it("al encender sugiere el nombre de tipo y comuna, y agrega un número si choca", async () => {
    const s = await setup();
    const first = await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true });
    expect(first).toEqual({
      page: { enabled: true, slug: "casa-paine", tourUrl: null, aerialMediaId: null, area: null },
      path: "/p/casa-paine",
      hasContact: true,
    });
    const other = await s.listings.create(newListing(s.mine.id, "P2"));
    const second = await setListingPage(s.deps, ADMIN, { listingId: other.id, enabled: true });
    expect(second.page.slug).toBe("casa-paine-2");
  });

  it("apagar conserva el nombre y los extras; null los quita", async () => {
    const s = await setup();
    await setListingPage(s.deps, ADMIN, {
      listingId: s.listing.id,
      enabled: true,
      slug: "casa-huelquen-paine",
      tourUrl: "https://my.matterport.com/show/?m=abc",
      approxArea: { lat: -33.812345, lng: -70.734567 },
    });
    const off = await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: false });
    expect(off.page).toEqual({
      enabled: false,
      slug: "casa-huelquen-paine",
      tourUrl: "https://my.matterport.com/show/?m=abc",
      aerialMediaId: null,
      area: { lat: -33.812, lng: -70.735, radiusM: 500 },
    });
    const cleared = await setListingPage(s.deps, ADMIN, {
      listingId: s.listing.id,
      enabled: false,
      tourUrl: null,
      approxArea: null,
    });
    expect(cleared.page.tourUrl).toBeNull();
    expect(cleared.page.area).toBeNull();
  });

  it("valida el nombre, el recorrido, la ubicación y un nombre en uso", async () => {
    const s = await setup();
    const id = s.listing.id;
    expect(
      await codeOf(
        setListingPage(s.deps, ADMIN, { listingId: id, enabled: true, slug: "Casa Paine" }),
      ),
    ).toBe("LISTING_PAGE_SLUG_INVALID");
    expect(
      await codeOf(
        setListingPage(s.deps, ADMIN, { listingId: id, enabled: true, tourUrl: "http://x.com" }),
      ),
    ).toBe("LISTING_PAGE_TOUR_URL_INVALID");
    expect(
      await codeOf(
        setListingPage(s.deps, ADMIN, {
          listingId: id,
          enabled: true,
          approxArea: { lat: -33, lng: -70, radiusM: 20_000 },
        }),
      ),
    ).toBe("LISTING_PAGE_AREA_INVALID");
    const other = await s.listings.create(newListing(s.mine.id, "P2"));
    await setListingPage(s.deps, ADMIN, { listingId: other.id, enabled: true, slug: "tomado" });
    expect(
      await codeOf(setListingPage(s.deps, ADMIN, { listingId: id, enabled: true, slug: "tomado" })),
    ).toBe("LISTING_PAGE_SLUG_TAKEN");
  });

  it("el video aéreo tiene que ser un video original de la misma propiedad", async () => {
    const s = await setup();
    const other = await s.listings.create(newListing(s.mine.id, "P2"));
    const video = (listingId: string, name: string, kind: "video" | "image" = "video") =>
      s.media.create({
        listingId,
        brokerId: s.mine.id,
        kind,
        storagePath: `brokers/${s.mine.id}/listings/${listingId}/original/${name}`,
        mime: kind === "video" ? "video/mp4" : "image/jpeg",
        bytes: 10,
        checksum: name,
        sortOrder: 0,
        isCover: false,
      });
    const own = await video(s.listing.id, "aereo.mp4");
    const foreign = await video(other.id, "ajeno.mp4");
    const photo = await video(s.listing.id, "foto.jpg", "image");
    for (const aerialMediaId of [foreign.id, photo.id, "no-existe"]) {
      expect(
        await codeOf(
          setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true, aerialMediaId }),
        ),
      ).toBe("LISTING_PAGE_AERIAL_INVALID");
    }
    const ok = await setListingPage(s.deps, ADMIN, {
      listingId: s.listing.id,
      enabled: true,
      aerialMediaId: own.id,
    });
    expect(ok.page.aerialMediaId).toBe(own.id);
  });

  it("encender sin WhatsApp del corredor pide allowNoContact", async () => {
    const s = await setup();
    const listing = await s.listings.create(newListing(s.mute.id, "M1"));
    expect(
      await codeOf(setListingPage(s.deps, ADMIN, { listingId: listing.id, enabled: true })),
    ).toBe("LISTING_PAGE_NO_CONTACT");
    const ok = await setListingPage(s.deps, ADMIN, {
      listingId: listing.id,
      enabled: true,
      allowNoContact: true,
    });
    expect(ok).toMatchObject({ page: { enabled: true }, hasContact: false });
    // Ya encendida, ajustarla no lo vuelve a pedir (F13-T05).
    const tuned = await setListingPage(s.deps, ADMIN, {
      listingId: listing.id,
      enabled: true,
      tourUrl: "https://my.matterport.com/show/?m=abc",
    });
    expect(tuned.page.tourUrl).toBe("https://my.matterport.com/show/?m=abc");
    // Apagar nunca lo pide.
    const off = await setListingPage(s.deps, ADMIN, { listingId: listing.id, enabled: false });
    expect(off.page.enabled).toBe(false);
  });

  it("el corredor maneja la suya; la de otro corredor no existe", async () => {
    const s = await setup();
    const own = await setListingPage(s.deps, brokerUser(s.mine.id), {
      listingId: s.listing.id,
      enabled: true,
    });
    expect(own.page.enabled).toBe(true);
    expect(
      await codeOf(
        setListingPage(s.deps, brokerUser(s.mute.id), { listingId: s.listing.id, enabled: false }),
      ),
    ).toBe("LISTING_NOT_FOUND");
    expect(
      await codeOf(setListingPage(s.deps, ADMIN, { listingId: "no-existe", enabled: true })),
    ).toBe("LISTING_NOT_FOUND");
  });
});

describe("getListingPage (F13-T05)", () => {
  it("sin página: apagada, sin ruta y con el nombre sugerido libre", async () => {
    const s = await setup();
    const other = await s.listings.create(newListing(s.mine.id, "P2"));
    await setListingPage(s.deps, ADMIN, { listingId: other.id, enabled: true });
    expect(await getListingPage(s.deps, ADMIN, s.listing.id)).toEqual({
      page: { enabled: false, slug: null, tourUrl: null, aerialMediaId: null, area: null },
      path: null,
      hasContact: true,
      suggestedSlug: "casa-paine-2",
    });
  });

  it("con nombre: su ruta y sin sugerencia; sin WhatsApp, hasContact false", async () => {
    const s = await setup();
    await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true });
    const state = await getListingPage(s.deps, brokerUser(s.mine.id), s.listing.id);
    expect(state.path).toBe("/p/casa-paine");
    expect(state.suggestedSlug).toBeNull();
    const silent = await s.listings.create(newListing(s.mute.id, "M1"));
    expect((await getListingPage(s.deps, ADMIN, silent.id)).hasContact).toBe(false);
  });

  it("la de otro corredor no existe", async () => {
    const s = await setup();
    expect(await codeOf(getListingPage(s.deps, brokerUser(s.mute.id), s.listing.id))).toBe(
      "LISTING_NOT_FOUND",
    );
    expect(await codeOf(getListingPage(s.deps, ADMIN, "no-existe"))).toBe("LISTING_NOT_FOUND");
  });
});

describe("getPublicListing", () => {
  it("apagada, inexistente o con un nombre inválido: el mismo error", async () => {
    const s = await setup();
    await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true });
    await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: false });
    for (const slug of ["casa-paine", "no-existe", "../x"]) {
      expect(await codeOf(getPublicListing(s.deps, { slug }))).toBe("LISTING_PAGE_NOT_FOUND");
    }
  });

  it("firma solo las variantes pi_4x3 (portada primero) y el video aéreo elegido", async () => {
    const s = await setup();
    const add = async (name: string, isCover: boolean, sortOrder: number) => {
      const original = await s.media.create({
        listingId: s.listing.id,
        brokerId: s.mine.id,
        kind: "image",
        storagePath: `orig/${name}.heic`,
        mime: "image/heic",
        bytes: 10,
        checksum: name,
        sortOrder,
        isCover,
      });
      await s.media.upsertDerivative({
        listingId: s.listing.id,
        brokerId: s.mine.id,
        kind: "image",
        role: "processed",
        variant: "pi_4x3",
        parentMediaId: original.id,
        storagePath: `pi/${name}.jpg`,
        mime: "image/jpeg",
        bytes: 5,
        checksum: `${name}-pi`,
        width: 1600,
        height: 1200,
        durationS: null,
      });
    };
    await add("a", false, 0);
    await add("b", true, 1);
    const aerial = await s.media.create({
      listingId: s.listing.id,
      brokerId: s.mine.id,
      kind: "video",
      storagePath: "orig/aereo.mp4",
      mime: "video/mp4",
      bytes: 10,
      checksum: "aereo",
      sortOrder: 2,
      isCover: false,
    });
    await setListingPage(s.deps, ADMIN, {
      listingId: s.listing.id,
      enabled: true,
      aerialMediaId: aerial.id,
    });
    const { view } = await getPublicListing(s.deps, { slug: "casa-paine", ttlSeconds: 60 });
    if (!view.available) throw new Error("debería estar disponible");
    expect(view.photos.map((photo) => photo.url)).toEqual([
      "https://r2.test/pi/b.jpg?ttl=60",
      "https://r2.test/pi/a.jpg?ttl=60",
    ]);
    expect(view.aerialVideoUrl).toBe("https://r2.test/orig/aereo.mp4?ttl=60");
    expect(s.signed).not.toContain("orig/a.heic");
    expect(view.whatsapp?.number).toBe("56911112222");
    const text = JSON.stringify(view);
    expect(text).not.toContain("Nota privada");
    expect(text).not.toContain("Casa 7");
    expect(text).not.toContain("Camino Inventado");
  });

  it("el recorrido 3D trae solo las vistas listas, en su orden y firmadas (F13-T18)", async () => {
    const s = await setup();
    await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true });
    const scene = (name: string, checksum: string, sortOrder: number) =>
      s.tourScenes.create({
        brokerId: s.mine.id,
        listingId: s.listing.id,
        name,
        sortOrder,
        storagePath: `tour/${checksum}.spz`,
        bytes: 10,
        checksum,
        startCamera: null,
        flip: false,
      });
    const living = await scene("Living", "b", 1);
    const exterior = await scene("Exterior", "a", 0);
    await scene("Pendiente", "c", 2);
    await s.tourScenes.markReady(living.id, 10);
    await s.tourScenes.markReady(exterior.id, 10);
    await s.tourScenes.update(exterior.id, {
      startCamera: { position: [1, 2, 3], target: [0, 0, 0] },
      flip: true,
    });
    const { view } = await getPublicListing(s.deps, { slug: "casa-paine", ttlSeconds: 60 });
    if (!view.available) throw new Error("debería estar disponible");
    expect(view.tour3d).toEqual([
      {
        id: exterior.id,
        name: "Exterior",
        url: "https://r2.test/tour/a.spz?ttl=60",
        startCamera: { position: [1, 2, 3], target: [0, 0, 0] },
        flip: true,
      },
      {
        id: living.id,
        name: "Living",
        url: "https://r2.test/tour/b.spz?ttl=60",
        startCamera: null,
        flip: false,
      },
    ]);
    expect(s.signed).not.toContain("tour/c.spz");
  });

  it("una propiedad cerrada responde available: false sin leer medios", async () => {
    const s = await setup();
    await setListingPage(s.deps, ADMIN, { listingId: s.listing.id, enabled: true });
    await s.listings.changeStatus(s.listing.id, "ready", "closed", { closeReason: "sold" });
    const result = await getPublicListing(s.deps, { slug: "casa-paine" });
    expect(result.view).toEqual({ available: false });
    expect(s.signed).toEqual([]);
  });
});
