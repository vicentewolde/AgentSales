import { describe, expect, it } from "vitest";
import type { BrokerData } from "../broker.js";
import type { PublishMode } from "../enums.js";
import { AppError } from "../errors.js";
import type { IgDmIntent, InstagramInboundEvent } from "../instagram-replies.js";
import type { NewListing } from "../ports/listing-repository.js";
import {
  createInMemoryBrokerRepository,
  createInMemoryInstagramReplyRepository,
  createInMemoryLeadRepository,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryPlatformAccountRepository,
} from "../testing/index.js";
import {
  type HandleInstagramDeps,
  handleInstagramEvent,
  ingestInstagramEvents,
  returnConversation,
} from "./instagram-events.js";

// F13-T07 y T08 (spec F13 §7): del comentario o el mensaje guardado a la respuesta (o el salto).

const NOW = new Date("2027-01-05T15:00:00Z");
const ACCOUNT_IG = "17841400000000001";

const brokerData: BrokerData = {
  slug: "vicentewolde-propiedades",
  name: "Vicente Wolde",
  brandName: "Vicente Wolde Propiedades",
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp: "+56 9 1111 2222",
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
};

const newListing = (brokerId: string): NewListing => ({
  brokerId,
  externalRef: "P1",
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
  attributes: { dormitorios: 4, sup_util_m2: 140 },
  sourceHash: "hash",
});

type Options = {
  serverMode?: PublishMode;
  liveEnabled?: boolean;
  repliesEnabled?: boolean;
  leadsEnabled?: boolean;
  dailyCap?: number;
  pageEnabled?: boolean;
  triggerEnabled?: boolean;
  intent?: IgDmIntent | Error;
  sendError?: AppError;
};

async function setup(options: Options = {}) {
  const brokers = createInMemoryBrokerRepository();
  const listings = createInMemoryListingRepository();
  const listingPages = createInMemoryListingPageRepository({ listings });
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const igReplies = createInMemoryInstagramReplyRepository({ now: () => NOW });
  const leads = createInMemoryLeadRepository();
  const broker = await brokers.create(brokerData);
  await brokers.setSettings(broker.id, { operatorOwned: true });
  if (options.liveEnabled ?? true) await brokers.setLiveEnabled(broker.id, true);
  const listing = await listings.create(newListing(broker.id));
  await listings.promoteToReady(listing.id);
  await listingPages.set(listing.id, {
    enabled: options.pageEnabled ?? true,
    slug: "casa-paine",
    tourUrl: null,
    aerialMediaId: null,
    area: null,
  });
  const account = await platformAccounts.upsertConnected({
    brokerId: broker.id,
    platform: "instagram",
    externalAccountId: ACCOUNT_IG,
    displayName: "@vicentewolde.propiedades",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA-prueba" },
  });
  igReplies.addAccount(account.id, ACCOUNT_IG, {
    repliesEnabled: options.repliesEnabled ?? true,
    leadsEnabled: options.leadsEnabled ?? false,
    dailyCap: options.dailyCap ?? 30,
    signature: "Vicente",
  });
  igReplies.setListingsWithPage(broker.id, [listing.id]);
  const trigger = await igReplies.upsertTrigger({
    brokerId: broker.id,
    accountId: account.id,
    listingId: listing.id,
    keyword: "casa",
    mediaExternalId: null,
    replyText: null,
    enabled: options.triggerEnabled ?? true,
  });
  const sent: Array<{ kind: string; target: string; text: string }> = [];
  const classified: string[] = [];
  const deps: HandleInstagramDeps = {
    igReplies,
    platformAccounts,
    brokers,
    listings,
    listingPages,
    leads,
    messaging: {
      async privateReply(_token, _ig, commentId, text) {
        if (options.sendError) throw options.sendError;
        sent.push({ kind: "private", target: commentId, text });
        return { messageId: `m-${sent.length}`, recipientId: "igsid-1" };
      },
      async sendMessage(_token, _ig, recipient, text) {
        if (options.sendError) throw options.sendError;
        sent.push({ kind: "dm", target: recipient, text });
        return { messageId: `m-${sent.length}` };
      },
    },
    classify: async (_broker, text) => {
      classified.push(text);
      if (options.intent instanceof Error) throw options.intent;
      return { intent: options.intent ?? "price", usage: null };
    },
    serverMode: options.serverMode ?? "live",
    publicBaseUrl: "https://agentsales.test",
    now: () => NOW,
  };
  const ingestDeps = { igReplies, platformAccounts, hashIgsid: (id: string) => `h:${id}` };
  const ingest = async (
    events: InstagramInboundEvent[],
    origin: "webhook" | "poll" | "simulate" = "webhook",
  ) => (await ingestInstagramEvents(ingestDeps, events, origin)).created;
  return { deps, igReplies, leads, broker, listing, account, trigger, sent, classified, ingest };
}

const comment = (
  overrides: Partial<Extract<InstagramInboundEvent, { kind: "comment" }>> = {},
): InstagramInboundEvent => ({
  kind: "comment",
  accountExternalId: ACCOUNT_IG,
  commentId: "c-1",
  fromId: "igsid-1",
  fromUsername: "persona.uno",
  text: "Quiero info de la CASÁ!",
  mediaId: "media-1",
  occurredAt: new Date(NOW.getTime() - 60_000),
  ...overrides,
});

const dm = (
  overrides: Partial<Extract<InstagramInboundEvent, { kind: "dm" }>> = {},
): InstagramInboundEvent => ({
  kind: "dm",
  accountExternalId: ACCOUNT_IG,
  mid: "mid-1",
  personId: "igsid-1",
  text: "¿Cuál es el precio?",
  isEcho: false,
  occurredAt: new Date(NOW.getTime() - 30_000),
  ...overrides,
});

describe("ingestInstagramEvents", () => {
  it("guarda una sola vez el mismo comentario (webhook y consulta) y descarta lo que no calza", async () => {
    const s = await setup();
    const first = await s.ingest([comment()]);
    const again = await s.ingest([comment()], "poll");
    const other = await s.ingest([comment({ commentId: "c-2", text: "lindo" })]);
    const foreign = await s.ingest([comment({ commentId: "c-3", accountExternalId: "999" })]);
    expect(first).toHaveLength(1);
    expect(again).toEqual([]);
    expect(other).toEqual([]);
    expect(foreign).toEqual([]);
    expect(s.igReplies.messages.size).toBe(1);
  });
});

describe("handleInstagramEvent: comentarios", () => {
  it("en vivo con las tres llaves manda UNA respuesta privada con el enlace", async () => {
    const s = await setup();
    const [id] = await s.ingest([comment()]);
    const result = await handleInstagramEvent(s.deps, id ?? "");
    expect(result).toMatchObject({ outcome: "replied", status: "sent" });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]?.target).toBe("c-1");
    expect(s.sent[0]?.text).toContain("https://agentsales.test/p/casa-paine");
    expect(s.sent[0]?.text).toContain("(respuesta automática)");
    // El mismo evento otra vez no vuelve a mandar.
    expect(await handleInstagramEvent(s.deps, id ?? "")).toEqual({ outcome: "ignored" });
    expect(s.sent).toHaveLength(1);
  });

  it.each([
    ["el servidor en simulación", { serverMode: "dry-run" as const }],
    ["la marca apagada", { liveEnabled: false }],
    ["las respuestas de la cuenta apagadas", { repliesEnabled: false }],
  ])("con %s queda simulado con su texto y no llama a Meta", async (_name, options) => {
    const s = await setup(options);
    const [id] = await s.ingest([comment()]);
    const result = await handleInstagramEvent(s.deps, id ?? "");
    expect(result).toMatchObject({ outcome: "replied", status: "simulated" });
    expect(s.sent).toEqual([]);
    const out = [...s.igReplies.messages.values()].find((m) => m.direction === "out");
    expect(out?.textOut).toContain("/p/casa-paine");
    expect(out?.mode).toBe("dry-run");
  });

  it("un evento de ig simulate es simulado aunque todo esté en vivo", async () => {
    const s = await setup();
    const [id] = await s.ingest([comment()], "simulate");
    expect(await handleInstagramEvent(s.deps, id ?? "")).toMatchObject({ status: "simulated" });
    expect(s.sent).toEqual([]);
  });

  it("salta con su motivo: tope, más de 7 días, propia cuenta, página apagada y palabra apagada", async () => {
    const capped = await setup({ dailyCap: 1 });
    const ids = await capped.ingest([
      comment(),
      comment({ commentId: "c-2", fromId: "igsid-2", fromUsername: "otra" }),
    ]);
    await handleInstagramEvent(capped.deps, ids[0] ?? "");
    expect(await handleInstagramEvent(capped.deps, ids[1] ?? "")).toEqual({
      outcome: "skipped",
      reason: "cap",
    });

    const old = await setup();
    const [oldId] = await old.ingest([
      comment({ occurredAt: new Date(NOW.getTime() - 8 * 24 * 3600 * 1000) }),
    ]);
    expect(await handleInstagramEvent(old.deps, oldId ?? "")).toMatchObject({
      reason: "comment_too_old",
    });

    const own = await setup();
    const [ownId] = await own.ingest([comment({ fromId: ACCOUNT_IG })]);
    expect(await handleInstagramEvent(own.deps, ownId ?? "")).toMatchObject({
      reason: "own_account",
    });

    const off = await setup({ pageEnabled: false });
    const [offId] = await off.ingest([comment()]);
    expect(await handleInstagramEvent(off.deps, offId ?? "")).toMatchObject({ reason: "page_off" });

    const quiet = await setup({ triggerEnabled: false });
    const [quietId] = await quiet.ingest([comment()]);
    expect(await handleInstagramEvent(quiet.deps, quietId ?? "")).toMatchObject({
      reason: "trigger_off",
    });
  });

  it("a la misma persona y palabra, una vez cada 30 días", async () => {
    const s = await setup();
    const [a, b] = await s.ingest([comment(), comment({ commentId: "c-2" })]);
    await handleInstagramEvent(s.deps, a ?? "");
    expect(await handleInstagramEvent(s.deps, b ?? "")).toMatchObject({ reason: "duplicate" });
    expect(s.sent).toHaveLength(1);
  });

  it("anota el interesado solo con el ajuste encendido, con el hash y el usuario", async () => {
    const off = await setup();
    const [offId] = await off.ingest([comment()]);
    await handleInstagramEvent(off.deps, offId ?? "");
    expect(await off.leads.list({ brokerId: off.broker.id }, 10)).toEqual([]);

    const on = await setup({ leadsEnabled: true });
    const [onId] = await on.ingest([comment()]);
    await handleInstagramEvent(on.deps, onId ?? "");
    const [lead] = await on.leads.list({ brokerId: on.broker.id }, 10);
    expect(lead).toMatchObject({
      source: "instagram",
      externalId: "h:igsid-1",
      name: "persona.uno",
      listingId: on.listing.id,
      phone: null,
      email: null,
    });
    expect(lead?.consent.basis).toBe("request");
    expect(lead?.consent.text).toBe("Comentó CASA para recibir información");
  });

  it("si la respuesta de Meta se pierde queda dudosa y no se reintenta", async () => {
    const s = await setup({
      sendError: new AppError("IG_UNAVAILABLE", "sin respuesta", { retriable: true }),
    });
    const [id] = await s.ingest([comment()]);
    expect(await handleInstagramEvent(s.deps, id ?? "")).toMatchObject({
      status: "outcome_unknown",
    });
    const rejected = await setup({ sendError: new AppError("IG_REQUEST_REJECTED") });
    const [other] = await rejected.ingest([comment()]);
    expect(await handleInstagramEvent(rejected.deps, other ?? "")).toMatchObject({
      status: "failed",
    });
  });
});

describe("handleInstagramEvent: mensajes directos", () => {
  it("una pregunta de precio recibe el dato público con el enlace", async () => {
    const s = await setup();
    const [id] = await s.ingest([dm()]);
    expect(await handleInstagramEvent(s.deps, id ?? "")).toMatchObject({ status: "sent" });
    expect(s.sent[0]?.kind).toBe("dm");
    expect(s.sent[0]?.text).toContain("UF 5.800");
    expect(s.sent[0]?.text).toContain("https://agentsales.test/p/casa-paine");
    expect(s.sent[0]?.text).toContain("(respuesta automática)");
  });

  it("nunca entrega notas internas, el número de departamento ni la dirección privada", async () => {
    for (const intent of ["location", "area", "bedrooms", "greeting", "link"] as const) {
      const s = await setup({ intent });
      const [id] = await s.ingest([dm()]);
      await handleInstagramEvent(s.deps, id ?? "");
      const text = s.sent.map((m) => m.text).join(" ");
      expect(text).not.toContain("Nota privada");
      expect(text).not.toContain("Casa 7");
      expect(text).not.toContain("Camino Inventado");
    }
  });

  it("lo que no está en la lista pasa al corredor una sola vez y la conversación se calla", async () => {
    const s = await setup({ intent: "other" });
    const [first, second] = await s.ingest([dm(), dm({ mid: "mid-2", text: "¿Puedo visitarla?" })]);
    await handleInstagramEvent(s.deps, first ?? "");
    expect(s.sent[0]?.text).toContain("Le paso tu pregunta a Vicente");
    expect(await handleInstagramEvent(s.deps, second ?? "")).toMatchObject({
      reason: "human_conversation",
    });
    const conversation = [...s.igReplies.conversations.values()][0];
    expect(conversation?.state).toBe("human");
    await returnConversation(s.deps, conversation?.id ?? "");
    const [third] = await s.ingest([dm({ mid: "mid-3", text: "¿Y el estacionamiento?" })]);
    // Sin dato de estacionamientos: vuelve a pasar al corredor, sin repetir el aviso.
    await handleInstagramEvent(s.deps, third ?? "");
    expect(s.sent).toHaveLength(1);
  });

  it("si la IA falla, pasa al corredor", async () => {
    const s = await setup({ intent: new AppError("LLM_BUDGET_EXCEEDED") });
    const [id] = await s.ingest([dm()]);
    await handleInstagramEvent(s.deps, id ?? "");
    expect(s.sent[0]?.text).toContain("Le paso tu pregunta");
  });

  it("un mensaje escrito a mano por el corredor calla la conversación; el eco propio no", async () => {
    const s = await setup();
    const [id] = await s.ingest([dm()]);
    await handleInstagramEvent(s.deps, id ?? "");
    const [ownEcho] = await s.ingest([dm({ mid: "m-1", isEcho: true, text: "eco" })]);
    await handleInstagramEvent(s.deps, ownEcho ?? "");
    expect([...s.igReplies.conversations.values()][0]?.state).toBe("auto");
    // Un eco lejos de cualquier envío del sistema lo escribió el corredor a mano.
    const [handEcho] = await s.ingest([
      dm({
        mid: "mano-1",
        isEcho: true,
        text: "hola",
        occurredAt: new Date(NOW.getTime() + 10 * 60_000),
      }),
    ]);
    await handleInstagramEvent(s.deps, handEcho ?? "");
    expect([...s.igReplies.conversations.values()][0]?.state).toBe("human");
    // El texto del eco no se guarda.
    expect(s.igReplies.messages.get(handEcho ?? "")?.textIn).toBeNull();
  });

  it("fuera de la ventana de 24 horas no responde", async () => {
    const s = await setup();
    const [id] = await s.ingest([dm({ occurredAt: new Date(NOW.getTime() - 25 * 3600 * 1000) })]);
    expect(await handleInstagramEvent(s.deps, id ?? "")).toMatchObject({
      reason: "window_expired",
    });
  });
});
