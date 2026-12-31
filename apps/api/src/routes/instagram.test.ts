import { createHmac } from "node:crypto";
import type { BrokerData, NewListing } from "@agentsales/core";
import type { InMemoryInstagramReplyRepository, InMemoryJobQueue } from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  accountRepliesResponseSchema,
  igConversationDetailResponseSchema,
  igKeywordListResponseSchema,
  igMessageListResponseSchema,
} from "../contracts/index.js";
import {
  TEST_ADMIN_TOKEN,
  TEST_INSTAGRAM_APP_SECRET,
  TEST_INSTAGRAM_VERIFY_TOKEN,
  testAuth,
  testDeps,
} from "../testing/index.js";

// F13-T11 (spec F13 §7.4.2, ADR-0049): el webhook firmado de Instagram y las rutas de respuestas.

const ORIGIN = "http://localhost:5173";
const MINE = "token-del-corredor-con-instagram";
const IG_USER = "17841400000000001";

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

const newListing = (brokerId: string): NewListing => ({
  brokerId,
  externalRef: "P-1",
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

const sign = (body: string, secret = TEST_INSTAGRAM_APP_SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const commentPayload = (commentId: string, account = IG_USER) =>
  JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: account,
        time: Math.floor(Date.now() / 1000),
        field: "comments",
        value: {
          id: commentId,
          text: "quiero la CASA",
          from: { id: "igsid-1", username: "persona" },
          media: { id: "media-1" },
        },
      },
    ],
  });

async function setup() {
  const auth = testAuth();
  const deps = testDeps({ access: { allowedHosts: ["localhost"], allowedOrigins: [ORIGIN] } });
  deps.auth = { ...auth, brokers: deps.brokers };
  const app = createApp(deps);
  const igReplies = deps.igReplies as InMemoryInstagramReplyRepository;
  const queue = deps.queue as InMemoryJobQueue;
  const mine = await deps.brokers.create(brokerData("mio"));
  const theirs = await deps.brokers.create(brokerData("ajeno"));
  const listing = await deps.listings.create(newListing(mine.id));
  await deps.listings.promoteToReady(listing.id);
  const account = await deps.platformAccounts.upsertConnected({
    brokerId: mine.id,
    platform: "instagram",
    externalAccountId: IG_USER,
    displayName: "@vicentewolde.propiedades",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA" },
  });
  igReplies.addAccount(account.id, IG_USER);
  const user = auth.repos.seed.user({
    email: "corredor-ig@ejemplo.cl",
    name: "Corredor",
    role: "broker",
    brokerId: mine.id,
  });
  auth.repos.seed.session({ userId: user.id, tokenHash: auth.tokens.hash(MINE), client: "panel" });
  const as =
    (token: string) =>
    (path: string, init: RequestInit & { json?: unknown } = {}) =>
      app.request(path, {
        ...init,
        ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.json === undefined ? {} : { "content-type": "application/json" }),
        },
      });
  const hook = (body: string, signature: string | undefined) =>
    app.request("/webhooks/instagram", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature === undefined ? {} : { "x-hub-signature-256": signature }),
      },
      body,
    });
  return {
    deps,
    app,
    igReplies,
    queue,
    mine,
    theirs,
    listing,
    account,
    broker: as(MINE),
    admin: as(TEST_ADMIN_TOKEN),
    hook,
  };
}

async function withKeyword(s: Awaited<ReturnType<typeof setup>>) {
  await s.deps.listingPages.set(s.listing.id, {
    enabled: true,
    slug: "casa-paine",
    tourUrl: null,
    aerialMediaId: null,
    area: null,
  });
  const res = await s.broker(`/listings/${s.listing.id}/instagram-keyword`, {
    method: "PUT",
    json: { accountId: s.account.id, keyword: "Casa", enabled: true },
  });
  expect(res.status).toBe(200);
}

describe("GET /webhooks/instagram (verificación)", () => {
  it("devuelve el challenge solo con el token correcto", async () => {
    const s = await setup();
    const ok = await s.app.request(
      `/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${TEST_INSTAGRAM_VERIFY_TOKEN}&hub.challenge=12345`,
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await s.app.request(
      "/webhooks/instagram?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=12345",
    );
    expect(bad.status).toBe(403);
    expect(await bad.text()).not.toContain("12345");
  });
});

describe("POST /webhooks/instagram", () => {
  it("una firma mala o ausente es 401 y no guarda nada", async () => {
    const s = await setup();
    await withKeyword(s);
    const body = commentPayload("c-1");
    expect((await s.hook(body, undefined)).status).toBe(401);
    expect((await s.hook(body, sign(body, "otra-clave"))).status).toBe(401);
    expect(s.igReplies.messages.size).toBe(0);
    expect(s.queue.jobs).toEqual([]);
  });

  it("con firma buena responde 200 también a una cuenta desconocida, sin guardar", async () => {
    const s = await setup();
    const body = commentPayload("c-1", "999");
    const res = await s.hook(body, sign(body));
    expect(res.status).toBe(200);
    expect(s.igReplies.messages.size).toBe(0);
  });

  it("guarda el comentario una vez y encola ig.event una vez", async () => {
    const s = await setup();
    await withKeyword(s);
    const body = commentPayload("c-1");
    expect((await s.hook(body, sign(body))).status).toBe(200);
    expect((await s.hook(body, sign(body))).status).toBe(200);
    expect(s.igReplies.messages.size).toBe(1);
    expect(s.queue.jobs.map((j) => j.name)).toEqual(["ig.event"]);
  });

  it("un cuerpo firmado pero ilegible responde 200 sin guardar", async () => {
    const s = await setup();
    const body = "no es json";
    expect((await s.hook(body, sign(body))).status).toBe(200);
    expect(s.igReplies.messages.size).toBe(0);
  });
});

describe("palabra clave y respuestas de la cuenta", () => {
  it("encender la palabra exige la página encendida; lo ajeno es 404", async () => {
    const s = await setup();
    const res = await s.broker(`/listings/${s.listing.id}/instagram-keyword`, {
      method: "PUT",
      json: { accountId: s.account.id, keyword: "casa", enabled: true },
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "LISTING_PAGE_REQUIRED",
    );
    await withKeyword(s);
    const list = igKeywordListResponseSchema.parse(
      await (await s.broker(`/listings/${s.listing.id}/instagram-keyword`)).json(),
    );
    expect(list.keywords[0]?.trigger.keyword).toBe("casa");
    expect(list.keywords[0]?.preview).toContain(`${ORIGIN}/p/casa-paine`);
    expect(list.accounts.map((a) => a.id)).toEqual([s.account.id]);
    const theirListing = await s.deps.listings.create(newListing(s.theirs.id));
    expect((await s.broker(`/listings/${theirListing.id}/instagram-keyword`)).status).toBe(404);
  });

  it("las respuestas de la cuenta las enciende solo el administrador, con los permisos", async () => {
    const s = await setup();
    const body = { enabled: true };
    expect(
      (await s.broker(`/accounts/${s.account.id}/replies`, { method: "PUT", json: body })).status,
    ).toBe(403);
    await s.deps.brokers.setSettings(s.mine.id, { operatorOwned: true });
    const res = await s.admin(`/accounts/${s.account.id}/replies`, { method: "PUT", json: body });
    expect(res.status).toBe(409);
    const view = accountRepliesResponseSchema.parse(
      await (await s.broker(`/accounts/${s.account.id}/replies`)).json(),
    );
    expect(view).toMatchObject({ repliesEnabled: false, dailyCap: 30 });
    expect(view.missingScopes).toHaveLength(2);
  });
});

describe("simular, el registro y las conversaciones", () => {
  it("con la marca en vivo no simula", async () => {
    const s = await setup();
    await s.deps.brokers.setSettings(s.mine.id, { operatorOwned: true });
    await s.deps.brokers.setLiveEnabled(s.mine.id, true);
    const live = createApp({ ...s.deps, publishMode: "live" });
    const res = await live.request(`/brokers/${s.mine.id}/instagram/simulate`, {
      method: "POST",
      body: JSON.stringify({ kind: "dm", text: "precio?" }),
      headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}`, "content-type": "application/json" },
    });
    expect(res.status).toBe(409);
  });

  it("un mensaje simulado se guarda y se encola; aparece en el registro y en su conversación", async () => {
    const s = await setup();
    const res = await s.broker(`/brokers/${s.mine.id}/instagram/simulate`, {
      method: "POST",
      json: { kind: "dm", text: "¿Cuál es el precio?" },
    });
    expect(res.status).toBe(200);
    expect(s.queue.jobs.map((j) => j.name)).toEqual(["ig.event"]);
    const list = igMessageListResponseSchema.parse(
      await (await s.broker(`/brokers/${s.mine.id}/instagram/messages`)).json(),
    );
    expect(list.messages).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("¿Cuál es el precio?");
    const conversationId = list.messages[0]?.conversationId ?? "";
    const detail = igConversationDetailResponseSchema.parse(
      await (await s.broker(`/instagram/conversations/${conversationId}`)).json(),
    );
    expect(detail.messages[0]?.textIn).toBe("¿Cuál es el precio?");
    expect(detail.conversation.username).toBeNull();
    const back = await s.broker(`/instagram/conversations/${conversationId}/return`, {
      method: "POST",
    });
    expect(back.status).toBe(200);
  });

  it("un comentario simulado que no calza no se guarda", async () => {
    const s = await setup();
    const res = await s.broker(`/brokers/${s.mine.id}/instagram/simulate`, {
      method: "POST",
      json: { kind: "comment", text: "lindo" },
    });
    expect(await res.json()).toMatchObject({ messageId: null });
  });
});

describe("POST /accounts/:id/replies/subscribe", () => {
  it("solo el administrador suscribe la cuenta al webhook", async () => {
    const s = await setup();
    expect(
      (await s.broker(`/accounts/${s.account.id}/replies/subscribe`, { method: "POST" })).status,
    ).toBe(403);
    expect(
      (await s.admin(`/accounts/${s.account.id}/replies/subscribe`, { method: "POST" })).status,
    ).toBe(200);
  });
});
