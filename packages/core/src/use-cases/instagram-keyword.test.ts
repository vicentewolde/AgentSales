import { describe, expect, it } from "vitest";
import type { BrokerData } from "../broker.js";
import { isAppError } from "../errors.js";
import type { NewListing } from "../ports/listing-repository.js";
import {
  createInMemoryBrokerRepository,
  createInMemoryInstagramReplyRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryPlatformAccountRepository,
} from "../testing/index.js";
import {
  getKeywordTriggers,
  missingReplyScopes,
  removeKeywordTrigger,
  setAccountReplies,
  setKeywordTrigger,
} from "./instagram-keyword.js";

// F13-T07 (spec F13 §7.4.2): la palabra de una propiedad y las respuestas de la cuenta.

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

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error("no lanzó");
};

async function setup() {
  const brokers = createInMemoryBrokerRepository();
  const listings = createInMemoryListingRepository();
  const listingPages = createInMemoryListingPageRepository({ listings });
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const igReplies = createInMemoryInstagramReplyRepository();
  const mine = await brokers.create(brokerData("mio"));
  const other = await brokers.create(brokerData("otro"));
  const listing = await listings.create(newListing(mine.id, "P1"));
  const second = await listings.create(newListing(mine.id, "P2"));
  const account = await platformAccounts.upsertConnected({
    brokerId: mine.id,
    platform: "instagram",
    externalAccountId: "1784",
    displayName: "@mio",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA" },
  });
  igReplies.addAccount(account.id, "1784");
  const deps = {
    listings,
    listingPages,
    platformAccounts,
    brokers,
    igReplies,
    publicBaseUrl: "https://agentsales.test",
  };
  return { deps, brokers, listingPages, platformAccounts, mine, other, listing, second, account };
}

describe("setKeywordTrigger", () => {
  it("normaliza la palabra, nace apagada si se pide y muestra la vista previa", async () => {
    const s = await setup();
    const view = await setKeywordTrigger(s.deps, brokerUser(s.mine.id), {
      listingId: s.listing.id,
      accountId: s.account.id,
      keyword: "CASÁ",
      enabled: false,
    });
    expect(view.trigger.keyword).toBe("casa");
    expect(view.trigger.enabled).toBe(false);
    expect(view.preview).toContain("{enlace}");
  });

  it("encender exige la página pública encendida", async () => {
    const s = await setup();
    const input = {
      listingId: s.listing.id,
      accountId: s.account.id,
      keyword: "casa",
      enabled: true,
    };
    expect(await codeOf(setKeywordTrigger(s.deps, ADMIN, input))).toBe("LISTING_PAGE_REQUIRED");
    await s.listingPages.set(s.listing.id, {
      enabled: true,
      slug: "casa-paine",
      tourUrl: null,
      aerialMediaId: null,
      area: null,
    });
    const view = await setKeywordTrigger(s.deps, ADMIN, input);
    expect(view.preview).toContain("https://agentsales.test/p/casa-paine");
  });

  it("rechaza palabras inválidas, textos sin enlace, palabras tomadas y lo ajeno", async () => {
    const s = await setup();
    const base = { listingId: s.listing.id, accountId: s.account.id, enabled: false };
    expect(
      await codeOf(setKeywordTrigger(s.deps, ADMIN, { ...base, keyword: "dos palabras" })),
    ).toBe("IG_KEYWORD_INVALID");
    expect(
      await codeOf(
        setKeywordTrigger(s.deps, ADMIN, { ...base, keyword: "casa", replyText: "sin enlace" }),
      ),
    ).toBe("IG_REPLY_TEXT_INVALID");
    await setKeywordTrigger(s.deps, ADMIN, { ...base, keyword: "casa" });
    expect(
      await codeOf(
        setKeywordTrigger(s.deps, ADMIN, { ...base, listingId: s.second.id, keyword: "casa" }),
      ),
    ).toBe("IG_KEYWORD_TAKEN");
    expect(
      await codeOf(setKeywordTrigger(s.deps, brokerUser(s.other.id), { ...base, keyword: "otra" })),
    ).toBe("LISTING_NOT_FOUND");
  });

  it("se lista y se quita", async () => {
    const s = await setup();
    await setKeywordTrigger(s.deps, ADMIN, {
      listingId: s.listing.id,
      accountId: s.account.id,
      keyword: "casa",
      enabled: false,
    });
    expect(await getKeywordTriggers(s.deps, ADMIN, s.listing.id)).toHaveLength(1);
    expect(await removeKeywordTrigger(s.deps, ADMIN, s.listing.id)).toBe(1);
    expect(await getKeywordTriggers(s.deps, ADMIN, s.listing.id)).toEqual([]);
  });
});

describe("setAccountReplies", () => {
  it("solo el administrador, y encender exige corredor propio y los dos permisos", async () => {
    const s = await setup();
    expect(
      await codeOf(
        setAccountReplies(s.deps, brokerUser(s.mine.id), s.account.id, { enabled: true }),
      ),
    ).toBe("FORBIDDEN");
    expect(await codeOf(setAccountReplies(s.deps, ADMIN, s.account.id, { enabled: true }))).toBe(
      "IG_ACCOUNT_INVALID",
    );
    await s.brokers.setSettings(s.mine.id, { operatorOwned: true });
    expect(await codeOf(setAccountReplies(s.deps, ADMIN, s.account.id, { enabled: true }))).toBe(
      "IG_SCOPE_MISSING",
    );
    await s.platformAccounts.mergeMeta(s.account.id, {
      accountType: "BUSINESS",
      permissions: [
        "instagram_business_basic",
        "instagram_business_manage_comments",
        "instagram_business_manage_messages",
      ],
      connectedAt: new Date().toISOString(),
      tokenRefreshedAt: null,
      tokenExpiryEstimated: false,
    });
    const settings = await setAccountReplies(s.deps, ADMIN, s.account.id, {
      enabled: true,
      dailyCap: 30,
      signature: "Vicente",
    });
    expect(settings).toMatchObject({ repliesEnabled: true, dailyCap: 30, signature: "Vicente" });
    expect(
      await codeOf(setAccountReplies(s.deps, ADMIN, s.account.id, { enabled: true, dailyCap: 0 })),
    ).toBe("IG_DAILY_CAP_INVALID");
  });

  it("dice qué permisos faltan", () => {
    expect(missingReplyScopes({ meta: {} })).toHaveLength(2);
  });
});
