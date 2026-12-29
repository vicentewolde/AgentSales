import type { BrokerData, NewListing } from "@agentsales/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  errorBodySchema,
  listingPageResponseSchema,
  publicListingResponseSchema,
} from "../contracts/index.js";
import { createRateLimiter } from "../rate-limit.js";
import { TEST_ADMIN_TOKEN, testAuth, testDeps } from "../testing/index.js";
import { publicListingMeta } from "./public-listings.js";

// F13-T03 (spec F13 §4.2, ADR-0047): la página pública sin sesión y encenderla con sesión.

const BROKER_TOKEN = "token-del-corredor-con-pagina";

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

const newListing = (brokerId: string, ref: string): NewListing => ({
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
  attributes: { dormitorios: 4, sector_referencia: "Frente a la plaza inventada" },
  sourceHash: "hash",
});

async function setup(options: { rateLimited?: boolean } = {}) {
  const auth = testAuth();
  const deps = testDeps(
    options.rateLimited
      ? { rateLimit: { limiter: createRateLimiter(), clientIp: () => "203.0.113.9" } }
      : {},
  );
  deps.auth = { ...auth, brokers: deps.brokers };
  const app = createApp(deps);
  const mine = await deps.brokers.create(brokerData("mio", "+56 9 1111 2222"));
  const mute = await deps.brokers.create(brokerData("mudo", null));
  const theirs = await deps.brokers.create(brokerData("ajeno", "+56 9 3333 4444"));
  const listing = await deps.listings.create(newListing(mine.id, "P1"));
  await deps.listings.promoteToReady(listing.id);
  const silent = await deps.listings.create(newListing(mute.id, "M1"));
  const foreign = await deps.listings.create(newListing(theirs.id, "A1"));
  const user = auth.repos.seed.user({
    email: "corredor-pagina@ejemplo.cl",
    name: "Corredor",
    role: "broker",
    brokerId: mine.id,
  });
  auth.repos.seed.session({
    userId: user.id,
    tokenHash: auth.tokens.hash(BROKER_TOKEN),
    client: "panel",
  });
  const put = (id: string, body: unknown, token = TEST_ADMIN_TOKEN) =>
    app.request(`/listings/${id}/page`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  // La página pública: sin sesión ni Origin.
  const open = (slug: string) => app.request(`/public/listings/${slug}`);
  return { deps, app, listing, silent, foreign, put, open };
}

describe("PUT /listings/:id/page", () => {
  it("enciende con el nombre sugerido y responde el contrato", async () => {
    const s = await setup();
    const response = await s.put(s.listing.id, {
      enabled: true,
      tourUrl: "https://my.matterport.com/show/?m=abc",
      approxArea: { lat: -33.81234, lng: -70.73456 },
    });
    expect(response.status).toBe(200);
    expect(listingPageResponseSchema.parse(await response.json())).toEqual({
      page: {
        enabled: true,
        slug: "casa-paine",
        tourUrl: "https://my.matterport.com/show/?m=abc",
        aerialMediaId: null,
        area: { lat: -33.812, lng: -70.735, radiusM: 500 },
      },
      path: "/p/casa-paine",
      url: "http://localhost:5173/p/casa-paine",
      hasContact: true,
      suggestedSlug: null,
    });
  });

  it("sin WhatsApp del corredor es 409 salvo allowNoContact; un nombre mal escrito es 400", async () => {
    const s = await setup();
    const blocked = await s.put(s.silent.id, { enabled: true });
    expect(blocked.status).toBe(409);
    expect(errorBodySchema.parse(await blocked.json()).error.code).toBe("LISTING_PAGE_NO_CONTACT");
    expect((await s.put(s.silent.id, { enabled: true, allowNoContact: true })).status).toBe(200);
    const bad = await s.put(s.listing.id, { enabled: true, slug: "Casa Paine" });
    expect(bad.status).toBe(400);
    expect(errorBodySchema.parse(await bad.json()).error.code).toBe("LISTING_PAGE_SLUG_INVALID");
    const taken = await s.put(s.listing.id, { enabled: true, slug: "casa-paine" });
    expect(taken.status).toBe(409);
    expect(errorBodySchema.parse(await taken.json()).error.code).toBe("LISTING_PAGE_SLUG_TAKEN");
  });

  it("el corredor enciende la suya; la de otro corredor es 404; sin sesión, 401", async () => {
    const s = await setup();
    expect((await s.put(s.listing.id, { enabled: true }, BROKER_TOKEN)).status).toBe(200);
    expect((await s.put(s.foreign.id, { enabled: true }, BROKER_TOKEN)).status).toBe(404);
    const anonymous = await s.app.request(`/listings/${s.listing.id}/page`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(anonymous.status).toBe(401);
  });
});

describe("GET /listings/:id/page (F13-T05)", () => {
  const get = (s: Awaited<ReturnType<typeof setup>>, id: string, token = TEST_ADMIN_TOKEN) =>
    s.app.request(`/listings/${id}/page`, { headers: { authorization: `Bearer ${token}` } });

  it("sin página: apagada, sin enlace y con el nombre sugerido; sin cambiar nada", async () => {
    const s = await setup();
    const response = await get(s, s.listing.id);
    expect(response.status).toBe(200);
    expect(listingPageResponseSchema.parse(await response.json())).toEqual({
      page: { enabled: false, slug: null, tourUrl: null, aerialMediaId: null, area: null },
      path: null,
      url: null,
      hasContact: true,
      suggestedSlug: "casa-paine",
    });
    expect((await s.deps.listingPages.get(s.listing.id))?.slug).toBeNull();
  });

  it("encendida: su enlace completo; el corredor ve la suya y la ajena es 404", async () => {
    const s = await setup();
    await s.put(s.listing.id, { enabled: true });
    const mine = await get(s, s.listing.id, BROKER_TOKEN);
    expect(mine.status).toBe(200);
    const body = listingPageResponseSchema.parse(await mine.json());
    expect(body.url).toBe("http://localhost:5173/p/casa-paine");
    expect(body.suggestedSlug).toBeNull();
    expect((await get(s, s.foreign.id, BROKER_TOKEN)).status).toBe(404);
    expect((await s.app.request(`/listings/${s.listing.id}/page`)).status).toBe(401);
  });
});

describe("GET /public/listings/:slug", () => {
  it("apagada e inexistente responden el mismo 404", async () => {
    const s = await setup();
    await s.put(s.listing.id, { enabled: true });
    await s.put(s.listing.id, { enabled: false });
    const disabled = await s.open("casa-paine");
    const missing = await s.open("no-existe");
    expect(disabled.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await disabled.json()).toEqual(await missing.json());
  });

  it("sin sesión, solo lo público, sin caché y con noindex", async () => {
    const s = await setup();
    await s.put(s.listing.id, { enabled: true });
    const response = await s.open("casa-paine");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const raw = await response.text();
    for (const secret of ["Nota privada", "Casa 7", "Camino Inventado", "plaza inventada", "mio"]) {
      expect(raw).not.toContain(secret);
    }
    const body = publicListingResponseSchema.parse(JSON.parse(raw));
    if (!body.available) throw new Error("debería estar disponible");
    expect(body.title).toBe("Casa en venta en Paine");
    expect(body.price.formatted).toBe("UF 5.800");
    expect(body.address).toBeNull();
    expect(body.whatsapp?.number).toBe("56911112222");
  });

  it("una propiedad cerrada responde available: false sin datos", async () => {
    const s = await setup();
    await s.put(s.listing.id, { enabled: true });
    await s.deps.listings.changeStatus(s.listing.id, "ready", "closed", { closeReason: "sold" });
    const response = await s.open("casa-paine");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ available: false });
  });

  it("tiene su propio límite de pedidos por IP", async () => {
    const s = await setup({ rateLimited: true });
    for (let index = 0; index < 60; index++) {
      expect((await s.open("no-existe")).status).toBe(404);
    }
    const limited = await s.open("no-existe");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).not.toBeNull();
  });
});

describe("publicListingMeta", () => {
  it("título, precio y comuna con la primera foto; null si no existe o está apagada", async () => {
    const s = await setup();
    await s.put(s.listing.id, { enabled: true });
    expect(await publicListingMeta(s.deps, "casa-paine")).toEqual({
      title: "Casa en venta en Paine",
      description: "UF 5.800 · Paine",
      imageUrl: null,
    });
    expect(await publicListingMeta(s.deps, "no-existe")).toBeNull();
    await s.put(s.listing.id, { enabled: false });
    expect(await publicListingMeta(s.deps, "casa-paine")).toBeNull();
  });
});
