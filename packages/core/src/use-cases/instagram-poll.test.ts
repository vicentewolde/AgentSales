import { describe, expect, it } from "vitest";
import type { BrokerData } from "../broker.js";
import { AppError } from "../errors.js";
import type { InstagramMessaging } from "../ports/instagram-messaging.js";
import type { NewListing } from "../ports/listing-repository.js";
import {
  createInMemoryBrokerRepository,
  createInMemoryInstagramReplyRepository,
  createInMemoryLeadRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryPlatformAccountRepository,
} from "../testing/index.js";
import { pollInstagramReplies } from "./instagram-poll.js";

// F13-T12 (D8, D18): la consulta de respaldo llega al mismo caso de uso que el webhook.

const NOW = new Date("2027-01-05T15:00:00Z");
const IG = "17841400000000001";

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

const listingData = (brokerId: string): NewListing => ({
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
  sourceHash: "h",
});

async function setup(messaging: Partial<InstagramMessaging> = {}) {
  const brokers = createInMemoryBrokerRepository();
  const listings = createInMemoryListingRepository();
  const listingPages = createInMemoryListingPageRepository({ listings });
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const igReplies = createInMemoryInstagramReplyRepository({ now: () => NOW });
  const broker = await brokers.create(brokerData);
  await brokers.setSettings(broker.id, { operatorOwned: true });
  const listing = await listings.create(listingData(broker.id));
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
    credentials: { accessToken: "IGAA" },
  });
  igReplies.addAccount(account.id, IG, { repliesEnabled: true });
  igReplies.setListingsWithPage(broker.id, [listing.id]);
  await igReplies.upsertTrigger({
    brokerId: broker.id,
    accountId: account.id,
    listingId: listing.id,
    keyword: "casa",
    mediaExternalId: null,
    replyText: null,
    enabled: true,
  });
  const calls: string[] = [];
  const fake: InstagramMessaging = {
    privateReply: async () => {
      throw new Error("no debe llamar a Meta en simulación");
    },
    sendMessage: async () => {
      throw new Error("no debe llamar a Meta en simulación");
    },
    recentMedia: async () => {
      calls.push("recentMedia");
      return [{ id: "media-1", createdAt: new Date(NOW.getTime() - 3600_000) }];
    },
    listComments: async () => [
      {
        id: "c-1",
        text: "CASA!",
        fromId: "igsid-1",
        fromUsername: "persona",
        createdAt: new Date(NOW.getTime() - 60_000),
      },
      { id: "c-2", text: "CASA", fromId: null, fromUsername: null, createdAt: NOW },
    ],
    listConversations: async () => [{ id: "conv-1", updatedAt: NOW }],
    conversationMessages: async () => [{ id: "m-1", createdAt: NOW }],
    message: async (_t, id) => {
      calls.push(`message:${id}`);
      return { id, fromId: "igsid-2", toId: IG, text: "¿precio?", createdAt: NOW };
    },
    subscribeAccount: async () => {},
    ...messaging,
  };
  const deps = {
    igReplies,
    platformAccounts,
    brokers,
    listings,
    listingPages,
    leads: createInMemoryLeadRepository(),
    messaging: fake,
    classify: async () => ({ intent: "price" as const, usage: null }),
    serverMode: "dry-run" as const,
    publicBaseUrl: "https://agentsales.test",
    hashIgsid: (id: string) => `h:${id}`,
    now: () => NOW,
  };
  return { deps, igReplies, calls, account };
}

describe("pollInstagramReplies", () => {
  it("lee comentarios y mensajes, los procesa una vez y en simulación no manda nada", async () => {
    const s = await setup();
    const first = await pollInstagramReplies(s.deps);
    expect(first).toMatchObject({ accounts: 1, created: 2, handled: 2, failed: [] });
    const out = [...s.igReplies.messages.values()].filter((m) => m.direction === "out");
    expect(out.map((m) => [m.kind, m.status])).toEqual([
      ["private_reply", "simulated"],
      ["dm_reply", "simulated"],
    ]);
    // La segunda vuelta no repite nada ni vuelve a pedir el detalle de un mensaje conocido.
    const second = await pollInstagramReplies(s.deps);
    expect(second.created).toBe(0);
    expect(s.calls.filter((c) => c === "message:m-1")).toHaveLength(1);
  });

  it("el error de una cuenta no corta la vuelta y queda anotado con su código", async () => {
    const s = await setup({
      listConversations: async () => {
        throw new AppError("IG_AUTH_INVALID");
      },
    });
    const result = await pollInstagramReplies(s.deps);
    expect(result.failed).toEqual([{ accountId: s.account.id, code: "IG_AUTH_INVALID" }]);
  });
});
