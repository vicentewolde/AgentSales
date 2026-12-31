import { Writable } from "node:stream";
import { createLogger } from "@agentsales/config";
import type { BrokerData, NewListing } from "@agentsales/core";
import {
  createInMemoryBrokerRepository,
  createInMemoryInstagramReplyRepository,
  createInMemoryLeadRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryPlatformAccountRepository,
} from "@agentsales/core/testing";
import { createInstagramMessaging } from "@agentsales/publishers";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { IG_POLL_SCHEDULE, igEventJob, igPollJob } from "./instagram.js";

// F13-T12 (spec F13 §7.4.1): los jobs de Instagram. Con el servidor en simulación nada llega a
// Meta: msw rechaza cualquier pedido sin handler y el de mensajes falla la prueba si se llama.

const IG = "17841400000000001";
const BASE = "https://graph.instagram.com/v25.0";
const sent: string[] = [];
const server = setupServer(
  http.post(`${BASE}/${IG}/messages`, () => {
    sent.push("messages");
    return HttpResponse.json({ message_id: "m" });
  }),
  http.get(`${BASE}/${IG}/media`, () =>
    HttpResponse.json({ data: [{ id: "media-1", timestamp: new Date().toISOString() }] }),
  ),
  http.get(`${BASE}/media-1/comments`, () =>
    HttpResponse.json({
      data: [
        {
          id: "c-1",
          text: "CASA",
          timestamp: new Date().toISOString(),
          from: { id: "igsid-1", username: "persona" },
        },
      ],
    }),
  ),
  http.get(`${BASE}/me/conversations`, () => HttpResponse.json({ data: [] })),
);
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  sent.length = 0;
});
afterAll(() => server.close());

const logger = createLogger(
  { level: "info" },
  new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  }),
);
const context = { jobId: "j1", logger, isLastAttempt: true, retryCount: 0 };

const brokerData: BrokerData = {
  slug: "vw",
  name: "Vicente Wolde",
  brandName: "VW",
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp: null,
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
};

async function setup() {
  const brokers = createInMemoryBrokerRepository();
  const listings = createInMemoryListingRepository();
  const listingPages = createInMemoryListingPageRepository({ listings });
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const igReplies = createInMemoryInstagramReplyRepository();
  const broker = await brokers.create(brokerData);
  await brokers.setSettings(broker.id, { operatorOwned: true });
  await brokers.setLiveEnabled(broker.id, true);
  const listing = await listings.create({
    brokerId: broker.id,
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
    sourceHash: "h",
  } satisfies NewListing);
  await listings.promoteToReady(listing.id);
  await listingPages.set(listing.id, {
    enabled: true,
    slug: "casa-paine",
    tourUrl: null,
    aerialMediaId: null,
    area: null,
  });
  const account = await platformAccounts.upsertConnected({
    brokerId: broker.id,
    platform: "instagram",
    externalAccountId: IG,
    displayName: "@vw",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA-prueba" },
  });
  igReplies.addAccount(account.id, IG, { repliesEnabled: true });
  await igReplies.upsertTrigger({
    brokerId: broker.id,
    accountId: account.id,
    listingId: listing.id,
    keyword: "casa",
    mediaExternalId: null,
    replyText: null,
    enabled: true,
  });
  const shared = {
    igReplies,
    platformAccounts,
    brokers,
    listings,
    listingPages,
    leads: createInMemoryLeadRepository(),
    messaging: createInstagramMessaging(),
    classify: async () => ({ intent: "price" as const, usage: null }),
    serverMode: "dry-run" as const,
    publicBaseUrl: "https://agentsales.test",
    hashIgsid: (id: string) => `h:${id}`,
  };
  return { shared, igReplies };
}

describe("ig.poll e ig.event", () => {
  it("corre cada 2 minutos con clave fija", () => {
    expect(IG_POLL_SCHEDULE).toMatchObject({ cron: "*/2 * * * *", singletonKey: "ig.poll" });
  });

  it("con el servidor en simulación la consulta responde simulado y no manda nada a Meta", async () => {
    const s = await setup();
    const signal = new AbortController().signal;
    await igPollJob({ shared: s.shared, signal }).run({}, context);
    const out = [...s.igReplies.messages.values()].filter((m) => m.direction === "out");
    expect(out.map((m) => m.status)).toEqual(["simulated"]);
    expect(out[0]?.textOut).toContain("https://agentsales.test/p/casa-paine");
    expect(sent).toEqual([]);
    // ig.event sobre el mismo evento ya procesado no hace nada.
    const inbound = [...s.igReplies.messages.values()].find((m) => m.direction === "in");
    await igEventJob({ shared: s.shared, signal }).run({ messageId: inbound?.id ?? "" }, context);
    expect(sent).toEqual([]);
  });
});
