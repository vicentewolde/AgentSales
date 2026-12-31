import { createInMemoryInstagramReplyRepository } from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../test/harness.js";
import {
  mediaIdOf,
  runAccountReplies,
  runIgConversations,
  runIgMessages,
  runIgSimulate,
  runListingKeyword,
} from "./instagram.js";

// F13-T13: `agentsales listing keyword`, `accounts replies` e `ig …` contra la API en proceso.

const IG = "17841400000000001";

async function setup(confirmAnswer = true) {
  const igReplies = createInMemoryInstagramReplyRepository();
  const h = harness({ deps: { igReplies } });
  const broker = await h.brokers.create(brokerData("propiedades"));
  const listing = await h.listings.create(newListing(broker.id, "HUELQUEN"));
  const account = await h.platformAccounts.upsertConnected({
    brokerId: broker.id,
    platform: "instagram",
    externalAccountId: IG,
    displayName: "@vicentewolde.propiedades",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA" },
  });
  igReplies.addAccount(account.id, IG);
  const questions: string[] = [];
  const deps = {
    ...h.io,
    client: h.client,
    cwd: process.cwd(),
    sleep: async () => {},
    confirm: async (question: string) => {
      questions.push(question);
      return confirmAnswer;
    },
  };
  return { h, igReplies, broker, listing, account, deps, questions };
}

describe("agentsales listing keyword", () => {
  it("guarda la palabra apagada, la muestra y encenderla pide la página y confirmar", async () => {
    const s = await setup();
    expect(await runListingKeyword(s.deps, s.listing.id, "Casa")).toBe(0);
    expect(s.h.text()).toContain("CASA");
    expect(s.h.text()).toContain("apagada");
    expect(await runListingKeyword(s.deps, s.listing.id, undefined, { on: true })).toBe(1);
    expect(s.h.errors()).toContain("LISTING_PAGE_REQUIRED");
    await s.h.listingPages.set(s.listing.id, {
      enabled: true,
      slug: "casa-paine",
      tourUrl: null,
      aerialMediaId: null,
      area: null,
    });
    expect(await runListingKeyword(s.deps, s.listing.id, undefined, { on: true })).toBe(0);
    expect(s.questions[0]).toContain("CASA");
    expect(s.h.text()).toContain("/p/casa-paine");
    expect(await runListingKeyword(s.deps, s.listing.id, "ninguna")).toBe(0);
    expect(s.h.text()).toContain("Sin palabra clave");
  });

  it("sin confirmar no enciende", async () => {
    const s = await setup(false);
    await s.h.listingPages.set(s.listing.id, {
      enabled: true,
      slug: "casa-paine",
      tourUrl: null,
      aerialMediaId: null,
      area: null,
    });
    expect(await runListingKeyword(s.deps, s.listing.id, "casa", { on: true })).toBe(1);
    expect((await s.igReplies.listTriggersByListing(s.listing.id)).length).toBe(0);
  });

  it("un enlace de post no sirve como id", () => {
    expect(() => mediaIdOf("https://www.instagram.com/reel/AbC123/")).toThrow();
    expect(mediaIdOf("17900000000000001")).toBe("17900000000000001");
  });
});

describe("agentsales accounts replies", () => {
  it("muestra el estado con los permisos que faltan y no enciende sin ellos", async () => {
    const s = await setup();
    expect(await runAccountReplies(s.deps, s.account.id, undefined)).toBe(0);
    expect(s.h.text()).toContain("apagadas");
    expect(s.h.text()).toContain("instagram_business_manage_messages");
    await s.h.brokers.setSettings(s.broker.id, { operatorOwned: true });
    expect(await runAccountReplies(s.deps, s.account.id, "on", { yes: true })).toBe(1);
    expect(s.h.errors()).toContain("IG_SCOPE_MISSING");
  });
});

describe("agentsales ig", () => {
  it("simulate guarda el evento simulado y messages lo muestra", async () => {
    const s = await setup();
    expect(
      await runIgSimulate(s.deps, "dm", "¿precio?", { broker: "propiedades", noWait: true }),
    ).toBe(0);
    expect(s.h.text()).toContain("Evento simulado");
    expect(await runIgMessages(s.deps, { broker: "propiedades" })).toBe(0);
    expect(s.h.text()).toContain("mensaje");
    expect(s.h.text()).not.toContain("¿precio?");
    expect(await runIgConversations(s.deps, { broker: "propiedades" })).toBe(0);
    expect(s.h.text()).toContain("Ninguna conversación espera por ti");
  });

  it("un comentario que no calza no se guarda", async () => {
    const s = await setup();
    expect(await runIgSimulate(s.deps, "comment", "lindo", { broker: "propiedades" })).toBe(0);
    expect(s.h.text()).toContain("no calza");
  });
});
