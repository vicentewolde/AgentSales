import { createFakeSecretBox } from "@agentsales/core/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBrokerPurgeRepository } from "../src/repositories/broker-purge.js";
import { createContentRunRepository } from "../src/repositories/content-runs.js";
import { createInstagramReplyRepository } from "../src/repositories/instagram-replies.js";
import { createMetaDeletionRepository } from "../src/repositories/meta-deletion-requests.js";
import {
  brokers,
  igConversations,
  igKeywordTriggers,
  igMessages,
  listings,
  platformAccounts,
} from "../src/schema.js";
import { createTestDatabase, type TestDatabase } from "./pglite.js";

// F13-T09 (spec F13 §7.4.3): palabras, conversaciones y registro sobre PGlite con la migración 0032.

describe("InstagramReplyRepository (Drizzle sobre PGlite)", () => {
  let testDb: TestDatabase;
  let brokerId: string;
  let listingId: string;
  let otherListingId: string;
  let accountId: string;
  const repo = () => createInstagramReplyRepository(testDb.db, createFakeSecretBox());

  const addBroker = async (slug: string) => {
    const [b] = await testDb.db
      .insert(brokers)
      .values({
        slug,
        name: slug,
        brandName: slug,
        primaryColor: "#123456",
        secondaryColor: "#abcdef",
      })
      .returning();
    return b?.id ?? "";
  };
  const addListing = async (owner: string, ref: string) => {
    const [l] = await testDb.db
      .insert(listings)
      .values({
        brokerId: owner,
        externalRef: ref,
        category: "real_estate",
        priceAmount: "5800",
        priceCurrency: "UF",
        source: "xlsx",
        sourceHash: "h",
        attributes: {},
      })
      .returning();
    return l?.id ?? "";
  };
  const addAccount = async (owner: string, external: string) => {
    const [a] = await testDb.db
      .insert(platformAccounts)
      .values({
        brokerId: owner,
        platform: "instagram",
        externalAccountId: external,
        displayName: "@cuenta",
        status: "connected",
      })
      .returning();
    return a?.id ?? "";
  };

  beforeAll(async () => {
    testDb = await createTestDatabase();
    brokerId = await addBroker("vicentewolde-propiedades");
    listingId = await addListing(brokerId, "R-1");
    otherListingId = await addListing(brokerId, "R-2");
    accountId = await addAccount(brokerId, "1784");
  });
  afterAll(async () => testDb.close());

  it("las respuestas de una cuenta nacen apagadas con tope 30, y se cambian", async () => {
    const r = repo();
    expect(await r.getAccountSettings(accountId)).toEqual({
      accountId,
      repliesEnabled: false,
      dailyCap: 30,
      leadsEnabled: false,
      signature: null,
    });
    expect(await r.accountIdByInstagramUser("1784")).toBe(accountId);
    await r.setAccountSettings(accountId, {
      repliesEnabled: true,
      dailyCap: 10,
      leadsEnabled: false,
      signature: "Vicente",
    });
    expect(await r.listRepliesEnabledAccountIds()).toEqual([accountId]);
    await expect(
      testDb.db.update(platformAccounts).set({ repliesDailyCap: 500 }),
    ).rejects.toThrow();
  });

  it("una palabra por propiedad y cuenta; la misma palabra no se repite con el mismo alcance", async () => {
    const r = repo();
    const base = {
      brokerId,
      accountId,
      mediaExternalId: null,
      replyText: null,
      enabled: false,
    };
    const first = await r.upsertTrigger({ ...base, listingId, keyword: "casa" });
    const replaced = await r.upsertTrigger({ ...base, listingId, keyword: "huelquen" });
    expect(replaced.id).toBe(first.id);
    await expect(
      r.upsertTrigger({ ...base, listingId: otherListingId, keyword: "huelquen" }),
    ).rejects.toMatchObject({ code: "IG_KEYWORD_TAKEN" });
    // Con otro alcance (un post) sí se puede.
    await r.upsertTrigger({
      ...base,
      listingId: otherListingId,
      keyword: "huelquen",
      mediaExternalId: "media-9",
    });
    expect(await r.listTriggersByAccount(accountId)).toHaveLength(2);
  });

  it("guarda cifrado el IGSID, el usuario y el texto, y es idempotente por el id de Meta", async () => {
    const r = repo();
    const conversation = await r.upsertConversation({
      brokerId,
      accountId,
      igsidHash: "hash-1",
      igsid: "igsid-secreto",
      username: "persona.secreta",
      inboundAt: null,
    });
    const again = await r.upsertConversation({
      brokerId,
      accountId,
      igsidHash: "hash-1",
      igsid: "igsid-secreto",
      username: null,
      inboundAt: new Date("2027-01-05T10:00:00Z"),
    });
    expect(again.id).toBe(conversation.id);
    expect(again.username).toBe("persona.secreta");
    expect(again.lastInboundAt?.toISOString()).toBe("2027-01-05T10:00:00.000Z");
    const input = {
      brokerId,
      accountId,
      conversationId: conversation.id,
      kind: "comment" as const,
      origin: "webhook" as const,
      externalId: "c-1",
      mediaExternalId: "media-1",
      triggerId: null,
      listingId,
      textIn: "quiero la CASA texto-secreto",
      occurredAt: new Date("2027-01-05T10:00:00Z"),
    };
    const first = await r.insertInbound(input);
    const second = await r.insertInbound({ ...input, origin: "poll" });
    expect(first.created).toBe(true);
    expect(second).toMatchObject({ created: false, message: { id: first.message.id } });
    expect((await r.getMessage(first.message.id))?.textIn).toBe("quiero la CASA texto-secreto");
    // Todo pasa por el `SecretBox` (el falso deja «sellado:<aad>:…»; el de verdad es AES-GCM).
    const [stored] = await testDb.db
      .select()
      .from(igConversations)
      .where(eq(igConversations.id, conversation.id));
    expect(stored?.igsidEncrypted).toMatch(/^sellado:ig_conversation:/);
    expect(stored?.usernameEncrypted).toMatch(/^sellado:ig_conversation:/);
    expect(stored?.igsidHash).toBe("hash-1");
    const [message] = await testDb.db
      .select()
      .from(igMessages)
      .where(eq(igMessages.id, first.message.id));
    expect(message?.textInEncrypted).toMatch(/^sellado:ig_message:/);
    expect(await r.knownInboundIds(accountId, ["c-1", "c-2"])).toEqual(["c-1"]);
  });

  it("una sola respuesta por evento, contada para los topes y el gasto de IA", async () => {
    const r = repo();
    const { message: inbound } = await r.insertInbound({
      brokerId,
      accountId,
      conversationId: null,
      kind: "dm",
      origin: "poll",
      externalId: "mid-1",
      mediaExternalId: null,
      triggerId: null,
      listingId: null,
      textIn: "precio?",
      occurredAt: new Date(),
    });
    const out = {
      brokerId,
      accountId,
      conversationId: null,
      replyToId: inbound.id,
      kind: "dm_reply" as const,
      triggerId: null,
      listingId,
      intent: "price" as const,
      textOut: "UF 5.800",
      mode: "dry-run" as const,
      status: "simulated" as const,
    };
    const a = await r.insertOutbound(out);
    const b = await r.insertOutbound(out);
    expect(a.created).toBe(true);
    expect(b).toMatchObject({ created: false, message: { id: a.message.id } });
    expect(await r.countOutbound({ accountId, statuses: ["simulated"], since: new Date(0) })).toBe(
      1,
    );
    await r.updateMessage(a.message.id, { status: "sent", externalId: "m-1" });
    expect((await r.findOutboundByExternalId(accountId, "m-1"))?.id).toBe(a.message.id);
    await r.setLlmUsage(inbound.id, {
      calls: 1,
      provider: "anthropic-api",
      model: "m",
      inputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 1,
      costUsd: 0.25,
      priceTable: null,
      requestIds: [],
    });
    const spend = await createContentRunRepository(testDb.db).sumLlmCost({
      from: new Date(0),
      to: new Date(Date.now() + 60_000),
      brokerId,
    });
    expect(spend[0]?.costUsd).toBeCloseTo(0.25);
  });

  it("borra el texto entrante viejo", async () => {
    const r = repo();
    await testDb.db
      .update(igMessages)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(igMessages.externalId, "c-1"));
    expect(await r.eraseInboundTextBefore(new Date("2026-06-01T00:00:00Z"))).toBe(1);
    const [row] = await testDb.db.select().from(igMessages).where(eq(igMessages.externalId, "c-1"));
    expect(row?.textInEncrypted).toBeNull();
  });

  it("el borrado de datos de Meta se lleva las conversaciones y el registro, y apaga las respuestas", async () => {
    await createMetaDeletionRepository(testDb.db).deauthorizeInstagramUser("1784");
    expect(await testDb.db.select().from(igConversations)).toEqual([]);
    expect(await testDb.db.select().from(igMessages)).toEqual([]);
    expect((await repo().getAccountSettings(accountId))?.repliesEnabled).toBe(false);
  });

  it("borrar el corredor se lleva sus palabras, conversaciones y mensajes", async () => {
    const r = repo();
    const conversation = await r.upsertConversation({
      brokerId,
      accountId,
      igsidHash: "hash-2",
      igsid: "x",
      username: null,
      inboundAt: null,
    });
    await r.insertInbound({
      brokerId,
      accountId,
      conversationId: conversation.id,
      kind: "dm",
      origin: "poll",
      externalId: "mid-9",
      mediaExternalId: null,
      triggerId: null,
      listingId: null,
      textIn: "hola",
      occurredAt: new Date(),
    });
    await createBrokerPurgeRepository(testDb.db).purge(brokerId);
    expect(await testDb.db.select().from(igKeywordTriggers)).toEqual([]);
    expect(await testDb.db.select().from(igConversations)).toEqual([]);
    expect(await testDb.db.select().from(igMessages)).toEqual([]);
  });
});
