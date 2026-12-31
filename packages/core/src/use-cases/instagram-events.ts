import type { AbortSignalLike } from "../abort.js";
import type { Broker } from "../broker.js";
import { chileDateOf, chileDateStart } from "../chile-time.js";
import type { PublishMode } from "../enums.js";
import { AppError, isAppError } from "../errors.js";
import {
  answerFromListing,
  commentMatches,
  conversationIsHuman,
  decideCommentReply,
  handoffText,
  IG_CONVERSATION_DAILY_CAP,
  IG_MESSAGE_MAX_BYTES,
  IG_MESSAGING_WINDOW_MS,
  IG_PERSON_KEYWORD_COOLDOWN_MS,
  type IgAccountSettings,
  type IgConversation,
  type IgDmIntent,
  type IgEventOrigin,
  type IgKeywordTrigger,
  type IgMessage,
  type IgMessageStatus,
  type IgSkipReason,
  type InstagramInboundEvent,
  igReplyMode,
  pageSlugInText,
  renderPrivateReply,
  utf8Bytes,
  withAutomaticNote,
} from "../instagram-replies.js";
import { receiveLead } from "../leads.js";
import { EMPTY_LISTING_PAGE, listingPagePath, publicListingView } from "../listing-page.js";
import type { LlmUsage } from "../llm-usage.js";
import { accessTokenOf, isManualAccount, type PlatformAccount } from "../platform-account.js";
import type { BrokerRepository } from "../ports/broker-repository.js";
import type { InstagramMessaging } from "../ports/instagram-messaging.js";
import type { InstagramReplyRepository } from "../ports/instagram-reply-repository.js";
import type { LeadRepository } from "../ports/lead-repository.js";
import type { ListingPageRepository } from "../ports/listing-page-repository.js";
import type { ListingRepository } from "../ports/listing-repository.js";
import type { PlatformAccountRepository } from "../ports/platform-account-repository.js";

// Lo que entra de Instagram (spec F13 §7, ADR-0049): `ingestInstagramEvents` guarda los eventos
// (del webhook o de la consulta, idempotente por el id de Meta) y `handleInstagramEvent` decide y
// responde uno. Los dos caminos de entrada terminan aquí (D8).

/** Lo que cuenta como «ya salió o pudo salir» para los topes y para no repetir. */
const COUNTED_STATUSES: readonly IgMessageStatus[] = [
  "simulated",
  "sending",
  "sent",
  "outcome_unknown",
];

/** Los errores de Meta tras los que el mensaje pudo haber salido: nunca se reintenta solo (D10). */
const AMBIGUOUS_SEND_ERRORS = new Set(["IG_UNAVAILABLE", "IG_ABORTED", "IG_UNEXPECTED_RESPONSE"]);

/** El eco de un mensaje recién enviado puede llegar antes de anotar su id: 2 minutos de gracia. */
const OWN_ECHO_GRACE_MS = 2 * 60 * 1000;

export type IngestInstagramDeps = {
  igReplies: Pick<
    InstagramReplyRepository,
    "accountIdByInstagramUser" | "listTriggersByAccount" | "upsertConversation" | "insertInbound"
  >;
  platformAccounts: Pick<PlatformAccountRepository, "get">;
  /** HMAC del IGSID con la sal del servidor (para buscar sin guardarlo en claro). */
  hashIgsid: (igsid: string) => string;
};

/** Si la cuenta puede usar las respuestas: Instagram por la API (no «a mano», ADR-0041). */
const isApiInstagram = (account: PlatformAccount | null): account is PlatformAccount =>
  account !== null && account.platform === "instagram" && !isManualAccount(account);

/** La palabra que calza con un comentario: primero la del post, después la de todos los posts. */
export function matchTrigger(
  triggers: readonly IgKeywordTrigger[],
  text: string,
  mediaId: string | null,
): IgKeywordTrigger | null {
  const candidates = triggers.filter((trigger) => commentMatches(text, trigger.keyword));
  return (
    candidates.find((t) => t.mediaExternalId !== null && t.mediaExternalId === mediaId) ??
    candidates.find((t) => t.mediaExternalId === null) ??
    null
  );
}

/**
 * Guarda los eventos que llegaron (spec §7.4.2, D16): descarta los de una cuenta que no es de
 * AgentSales (o es «a mano») y los comentarios que no calzan con ninguna palabra de la cuenta (no se
 * guarda lo que no se va a usar). Idempotente por cuenta e id de Meta: un aviso repetido, o el que
 * llega por webhook y por consulta, no se guarda dos veces. Devuelve los ids de los eventos nuevos,
 * que se procesan con `handleInstagramEvent`. Nunca llama a Meta ni a la IA.
 */
export async function ingestInstagramEvents(
  deps: IngestInstagramDeps,
  events: readonly InstagramInboundEvent[],
  origin: IgEventOrigin,
): Promise<{ created: string[] }> {
  const created: string[] = [];
  const accounts = new Map<string, PlatformAccount | null>();
  const triggers = new Map<string, IgKeywordTrigger[]>();
  for (const event of events) {
    let account = accounts.get(event.accountExternalId);
    if (account === undefined) {
      const accountId = await deps.igReplies.accountIdByInstagramUser(event.accountExternalId);
      const found = accountId === null ? null : await deps.platformAccounts.get(accountId);
      account = isApiInstagram(found) ? found : null;
      accounts.set(event.accountExternalId, account);
    }
    if (account === null) continue;
    if (event.kind === "comment") {
      let own = triggers.get(account.id);
      if (own === undefined) {
        own = await deps.igReplies.listTriggersByAccount(account.id);
        triggers.set(account.id, own);
      }
      const trigger = matchTrigger(own, event.text, event.mediaId);
      if (trigger === null) continue;
      const self = event.fromId === account.externalAccountId;
      const conversation = self
        ? null
        : await deps.igReplies.upsertConversation({
            brokerId: account.brokerId,
            accountId: account.id,
            igsidHash: deps.hashIgsid(event.fromId),
            igsid: event.fromId,
            username: event.fromUsername,
            inboundAt: null,
          });
      const { message, created: isNew } = await deps.igReplies.insertInbound({
        brokerId: account.brokerId,
        accountId: account.id,
        conversationId: conversation?.id ?? null,
        kind: "comment",
        origin,
        externalId: event.commentId,
        mediaExternalId: event.mediaId,
        triggerId: trigger.id,
        listingId: trigger.listingId,
        textIn: event.text,
        occurredAt: event.occurredAt,
      });
      if (isNew) created.push(message.id);
      continue;
    }
    if (event.personId === account.externalAccountId) continue;
    const conversation = await deps.igReplies.upsertConversation({
      brokerId: account.brokerId,
      accountId: account.id,
      igsidHash: deps.hashIgsid(event.personId),
      igsid: event.personId,
      username: null,
      inboundAt: event.isEcho ? null : event.occurredAt,
    });
    const { message, created: isNew } = await deps.igReplies.insertInbound({
      brokerId: account.brokerId,
      accountId: account.id,
      conversationId: conversation.id,
      kind: event.isEcho ? "echo" : "dm",
      origin,
      externalId: event.mid,
      mediaExternalId: null,
      triggerId: null,
      listingId: null,
      // El texto de un eco lo escribió la propia cuenta (o el corredor a mano): no se guarda.
      textIn: event.isEcho ? null : event.text,
      occurredAt: event.occurredAt,
    });
    if (isNew) created.push(message.id);
  }
  return { created };
}

/** Clasificar un mensaje con la IA del corredor (D12): la clase, o el motivo de no poder. */
export type ClassifyDm = (
  broker: Broker,
  text: string,
  options: { signal?: AbortSignalLike },
) => Promise<{ intent: IgDmIntent; usage: LlmUsage | null }>;

export type HandleInstagramDeps = {
  igReplies: InstagramReplyRepository;
  platformAccounts: Pick<PlatformAccountRepository, "get" | "getCredentials">;
  brokers: Pick<BrokerRepository, "findById">;
  listings: Pick<ListingRepository, "get">;
  listingPages: Pick<ListingPageRepository, "get" | "findBySlug">;
  leads: LeadRepository;
  messaging: Pick<InstagramMessaging, "privateReply" | "sendMessage">;
  classify: ClassifyDm;
  /** El modo del servidor (`PUBLISH_MODE`): solo entra a `igReplyMode` (ADR-0036). */
  serverMode: PublishMode;
  /** El origen de las páginas públicas (`PUBLIC_URL`), sin `/` final. */
  publicBaseUrl: string;
  now?: () => Date;
};

/** Lo que pasó con un evento, para el log del job (solo ids y códigos). */
export type HandleInstagramResult =
  | { outcome: "ignored" }
  | { outcome: "skipped"; reason: IgSkipReason }
  | { outcome: "processed" }
  | { outcome: "replied"; status: IgMessageStatus; outboundId: string };

type Context = {
  deps: HandleInstagramDeps;
  now: Date;
  inbound: IgMessage;
  account: PlatformAccount;
  broker: Broker;
  settings: IgAccountSettings;
  mode: PublishMode;
  signal: AbortSignalLike | undefined;
};

const dayStart = (now: Date) => chileDateStart(chileDateOf(now));

async function skip(ctx: Context, reason: IgSkipReason): Promise<HandleInstagramResult> {
  await ctx.deps.igReplies.updateMessage(ctx.inbound.id, { status: "skipped", skipReason: reason });
  return { outcome: "skipped", reason };
}

/** Si la conversación ya tuvo una respuesta automática (para «(respuesta automática)», D15). */
async function firstReply(ctx: Context, conversationId: string | null): Promise<boolean> {
  if (conversationId === null) return true;
  const count = await ctx.deps.igReplies.countOutbound({
    conversationId,
    statuses: COUNTED_STATUSES,
    mode: ctx.mode,
  });
  return count === 0;
}

/** La página pública de una propiedad: la vista (qué se muestra) y el enlace absoluto. */
async function pageOf(ctx: Context, listingId: string) {
  const listing = await ctx.deps.listings.get(listingId);
  if (listing === null || listing.brokerId !== ctx.broker.id) return null;
  const page = (await ctx.deps.listingPages.get(listing.id)) ?? EMPTY_LISTING_PAGE;
  if (!page.enabled || page.slug === null) return null;
  // Las fotos no hacen falta para responder: la vista igual decide qué datos son públicos.
  const view = publicListingView({
    listing,
    page,
    brokerWhatsapp: null,
    photos: [],
    aerialVideoUrl: null,
  });
  return { listing, view, link: `${ctx.deps.publicBaseUrl}${listingPagePath(page.slug)}` };
}

/**
 * Manda una vez (D10): anota lo que sale **antes** de llamar a Meta (uno solo por evento) y, si la
 * respuesta se pierde, queda `outcome_unknown` sin reintento. En simulación no llama a nadie.
 */
async function sendOnce(
  ctx: Context,
  input: {
    kind: "private_reply" | "dm_reply" | "handoff";
    conversation: IgConversation | null;
    text: string;
    triggerId: string | null;
    listingId: string | null;
    intent: IgDmIntent | null;
  },
): Promise<IgMessage> {
  const live = ctx.mode === "live";
  const { message, created } = await ctx.deps.igReplies.insertOutbound({
    brokerId: ctx.broker.id,
    accountId: ctx.account.id,
    conversationId: input.conversation?.id ?? null,
    replyToId: ctx.inbound.id,
    kind: input.kind,
    triggerId: input.triggerId,
    listingId: input.listingId,
    intent: input.intent,
    textOut: input.text,
    mode: ctx.mode,
    status: live ? "sending" : "simulated",
  });
  if (!created) {
    // Un intento anterior ya lo anotó: si quedó a medio camino, pudo haber salido.
    if (message.status === "sending") {
      return (
        (await ctx.deps.igReplies.updateMessage(message.id, { status: "outcome_unknown" })) ??
        message
      );
    }
    return message;
  }
  if (!live) return message;
  try {
    if (utf8Bytes(input.text) > IG_MESSAGE_MAX_BYTES) {
      throw new AppError("IG_MESSAGE_TOO_LONG", "El mensaje pasa de los 1000 bytes de Instagram");
    }
    const token = accessTokenOf(await ctx.deps.platformAccounts.getCredentials(ctx.account.id));
    const options = ctx.signal === undefined ? {} : { signal: ctx.signal };
    let messageId: string | null;
    if (input.kind === "private_reply") {
      if (ctx.inbound.externalId === null) throw new AppError("IG_EVENT_INVALID");
      ({ messageId } = await ctx.deps.messaging.privateReply(
        token,
        ctx.account.externalAccountId,
        ctx.inbound.externalId,
        input.text,
        options,
      ));
    } else {
      if (input.conversation === null) throw new AppError("IG_EVENT_INVALID");
      ({ messageId } = await ctx.deps.messaging.sendMessage(
        token,
        ctx.account.externalAccountId,
        input.conversation.igsid,
        input.text,
        options,
      ));
    }
    return (
      (await ctx.deps.igReplies.updateMessage(message.id, {
        status: "sent",
        externalId: messageId,
      })) ?? message
    );
  } catch (error) {
    const code = isAppError(error) ? error.code : "INTERNAL_ERROR";
    const ambiguous = !isAppError(error) || AMBIGUOUS_SEND_ERRORS.has(code);
    return (
      (await ctx.deps.igReplies.updateMessage(message.id, {
        status: ambiguous ? "outcome_unknown" : "failed",
        errorCode: code,
      })) ?? message
    );
  }
}

async function replied(ctx: Context, out: IgMessage): Promise<HandleInstagramResult> {
  await ctx.deps.igReplies.updateMessage(ctx.inbound.id, { status: "processed" });
  return { outcome: "replied", status: out.status, outboundId: out.id };
}

async function handleComment(ctx: Context): Promise<HandleInstagramResult> {
  const { deps, inbound } = ctx;
  const trigger =
    inbound.triggerId === null ? null : await deps.igReplies.getTrigger(inbound.triggerId);
  if (trigger === null) return skip(ctx, "trigger_off");
  const conversation =
    inbound.conversationId === null
      ? null
      : await deps.igReplies.getConversation(inbound.conversationId);
  const page = await pageOf(ctx, trigger.listingId);
  const recent =
    conversation === null
      ? 0
      : await deps.igReplies.countPrivateReplies({
          triggerId: trigger.id,
          conversationId: conversation.id,
          statuses: COUNTED_STATUSES,
          mode: ctx.mode,
          since: new Date(ctx.now.getTime() - IG_PERSON_KEYWORD_COOLDOWN_MS),
        });
  const sentToday = await deps.igReplies.countOutbound({
    accountId: ctx.account.id,
    statuses: COUNTED_STATUSES,
    mode: ctx.mode,
    since: dayStart(ctx.now),
  });
  const decision = decideCommentReply({
    fromId: conversation === null ? ctx.account.externalAccountId : conversation.igsid,
    accountExternalId: ctx.account.externalAccountId,
    commentedAt: inbound.occurredAt,
    now: ctx.now,
    triggerEnabled: trigger.enabled,
    pageAvailable: page?.view.available === true,
    humanConversation: conversation !== null && conversationIsHuman(conversation, ctx.now),
    alreadyRepliedRecently: recent > 0,
    sentToday,
    dailyCap: ctx.settings.dailyCap,
  });
  if (decision.action === "skip") return skip(ctx, decision.reason);
  if (page === null || !page.view.available) return skip(ctx, "page_off");
  const text = renderPrivateReply(trigger.replyText, { title: page.view.title, link: page.link });
  const out = await sendOnce(ctx, {
    kind: "private_reply",
    conversation,
    text: withAutomaticNote(text, await firstReply(ctx, conversation?.id ?? null)),
    triggerId: trigger.id,
    listingId: trigger.listingId,
    intent: null,
  });
  if (conversation !== null) {
    await deps.igReplies.updateConversation(conversation.id, { listingId: trigger.listingId });
    // P3 (D11): solo con el ajuste de la cuenta encendido, y solo si la respuesta salió de verdad.
    if (ctx.settings.leadsEnabled && out.status === "sent" && conversation.username !== null) {
      const { lead } = await receiveLead(deps, {
        brokerId: ctx.broker.id,
        source: "instagram",
        // El hash con sal, no el IGSID: en la base no queda el id en claro (spec §7.5).
        externalId: conversation.igsidHash,
        listingId: trigger.listingId,
        name: conversation.username,
        consent: {
          given: true,
          basis: "request",
          text: `Comentó ${trigger.keyword.toUpperCase()} para recibir información`,
          at: ctx.now,
        },
      });
      await deps.igReplies.updateConversation(conversation.id, { leadId: lead.id });
    }
  }
  return replied(ctx, out);
}

/** De qué propiedad se habla (D13): la de la conversación, la nombrada o la única con página. */
async function listingOfConversation(
  ctx: Context,
  conversation: IgConversation,
  text: string | null,
): Promise<string | null> {
  if (conversation.listingId !== null) return conversation.listingId;
  if (text !== null) {
    const trigger = matchTrigger(
      await ctx.deps.igReplies.listTriggersByAccount(ctx.account.id),
      text,
      null,
    );
    if (trigger !== null) return trigger.listingId;
    const slug = pageSlugInText(text);
    if (slug !== null) {
      const found = await ctx.deps.listingPages.findBySlug(slug);
      if (found !== null && found.listing.brokerId === ctx.broker.id) return found.listing.id;
    }
  }
  const enabled = await ctx.deps.igReplies.listingIdsWithPage(ctx.broker.id);
  return enabled.length === 1 ? (enabled[0] ?? null) : null;
}

/** Pasa la conversación al corredor (D14): el aviso una sola vez por conversación. */
async function handOff(
  ctx: Context,
  conversation: IgConversation,
  listingId: string | null,
  intent: IgDmIntent | null,
): Promise<HandleInstagramResult> {
  const { deps } = ctx;
  await deps.igReplies.updateConversation(conversation.id, {
    state: "human",
    humanSince: ctx.now,
  });
  const already = await deps.igReplies.countOutbound({
    conversationId: conversation.id,
    kinds: ["handoff"],
    statuses: COUNTED_STATUSES,
    mode: ctx.mode,
  });
  if (already > 0) {
    await deps.igReplies.updateMessage(ctx.inbound.id, { status: "processed", intent });
    return { outcome: "processed" };
  }
  const name = ctx.settings.signature ?? ctx.broker.name;
  const out = await sendOnce(ctx, {
    kind: "handoff",
    conversation,
    text: withAutomaticNote(handoffText(name), await firstReply(ctx, conversation.id)),
    triggerId: null,
    listingId,
    intent,
  });
  await deps.igReplies.updateMessage(ctx.inbound.id, { intent });
  return replied(ctx, out);
}

async function handleDm(ctx: Context): Promise<HandleInstagramResult> {
  const { deps, inbound } = ctx;
  const conversation =
    inbound.conversationId === null
      ? null
      : await deps.igReplies.getConversation(inbound.conversationId);
  if (conversation === null) return { outcome: "ignored" };
  if (conversationIsHuman(conversation, ctx.now)) return skip(ctx, "human_conversation");
  if (conversation.state === "human") {
    // Pasaron los 7 días: vuelve a las respuestas automáticas.
    await deps.igReplies.updateConversation(conversation.id, { state: "auto", humanSince: null });
  }
  if (ctx.now.getTime() - inbound.occurredAt.getTime() > IG_MESSAGING_WINDOW_MS) {
    return skip(ctx, "window_expired");
  }
  const today = dayStart(ctx.now);
  const conversationToday = await deps.igReplies.countOutbound({
    conversationId: conversation.id,
    kinds: ["dm_reply", "handoff"],
    statuses: COUNTED_STATUSES,
    mode: ctx.mode,
    since: today,
  });
  if (conversationToday >= IG_CONVERSATION_DAILY_CAP) return skip(ctx, "conversation_cap");
  const sentToday = await deps.igReplies.countOutbound({
    accountId: ctx.account.id,
    statuses: COUNTED_STATUSES,
    mode: ctx.mode,
    since: today,
  });
  if (sentToday >= ctx.settings.dailyCap) return skip(ctx, "cap");

  const listingId = await listingOfConversation(ctx, conversation, inbound.textIn);
  if (listingId === null) return handOff(ctx, conversation, null, null);
  if (conversation.listingId === null) {
    await deps.igReplies.updateConversation(conversation.id, { listingId });
  }
  await deps.igReplies.updateMessage(inbound.id, { listingId });
  const page = await pageOf(ctx, listingId);
  if (page === null || inbound.textIn === null || inbound.textIn.trim() === "") {
    return handOff(ctx, conversation, listingId, null);
  }
  let intent: IgDmIntent;
  try {
    const classified = await deps.classify(ctx.broker, inbound.textIn, {
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    });
    intent = classified.intent;
    if (classified.usage !== null) await deps.igReplies.setLlmUsage(inbound.id, classified.usage);
  } catch (error) {
    // Un corte del worker se reintenta; cualquier otro fallo de la IA (o su tope) pasa al corredor.
    if (isAppError(error) && error.code === "LLM_ABORTED") throw error;
    return handOff(ctx, conversation, listingId, null);
  }
  const answer = answerFromListing(intent, page.view, page.link);
  if (answer === null) return handOff(ctx, conversation, listingId, intent);
  await deps.igReplies.updateMessage(inbound.id, { intent });
  const out = await sendOnce(ctx, {
    kind: "dm_reply",
    conversation,
    text: withAutomaticNote(answer, await firstReply(ctx, conversation.id)),
    triggerId: null,
    listingId,
    intent,
  });
  return replied(ctx, out);
}

/**
 * El eco de un mensaje de la propia cuenta (D14): si no es uno que mandó el sistema, lo escribió el
 * corredor a mano desde Instagram y la conversación pasa a él por 7 días.
 */
async function handleEcho(ctx: Context): Promise<HandleInstagramResult> {
  const { deps, inbound } = ctx;
  const own =
    inbound.externalId === null
      ? null
      : await deps.igReplies.findOutboundByExternalId(ctx.account.id, inbound.externalId);
  if (own === null && inbound.conversationId !== null) {
    // Un envío del sistema en esa conversación cerca de la hora del eco (por consulta, el eco se ve
    // minutos después) también es propio: el id del eco puede no ser el que devolvió el envío.
    const at = inbound.occurredAt.getTime();
    const nearby = await deps.igReplies.countOutbound({
      conversationId: inbound.conversationId,
      statuses: ["sending", "sent", "outcome_unknown"],
      since: new Date(at - OWN_ECHO_GRACE_MS),
      until: new Date(at + OWN_ECHO_GRACE_MS),
    });
    if (nearby === 0) {
      await deps.igReplies.updateConversation(inbound.conversationId, {
        state: "human",
        humanSince: ctx.now,
      });
    }
  }
  await deps.igReplies.updateMessage(inbound.id, { status: "processed" });
  return { outcome: "processed" };
}

/**
 * Procesa un evento guardado (spec §7.2, D9 a D15): un comentario con la palabra recibe la
 * respuesta privada con el enlace; un mensaje directo, la respuesta con los datos públicos o el
 * paso al corredor; un eco escrito a mano calla la conversación. Lo que no corresponde queda
 * `skipped` con su motivo. El modo sale de `igReplyMode` (tres llaves). Un evento ya procesado no
 * se vuelve a procesar.
 */
export async function handleInstagramEvent(
  deps: HandleInstagramDeps,
  messageId: string,
  options: { signal?: AbortSignalLike } = {},
): Promise<HandleInstagramResult> {
  const inbound = await deps.igReplies.getMessage(messageId);
  if (inbound === null || inbound.direction !== "in" || inbound.status !== "received") {
    return { outcome: "ignored" };
  }
  const now = (deps.now ?? (() => new Date()))();
  const account = await deps.platformAccounts.get(inbound.accountId);
  const broker = account === null ? null : await deps.brokers.findById(account.brokerId);
  const settings = await deps.igReplies.getAccountSettings(inbound.accountId);
  if (!isApiInstagram(account) || broker === null || settings === null) {
    await deps.igReplies.updateMessage(inbound.id, {
      status: "skipped",
      skipReason: "replies_off",
    });
    return { outcome: "skipped", reason: "replies_off" };
  }
  const ctx: Context = {
    deps,
    now,
    inbound,
    account,
    broker,
    settings,
    mode: igReplyMode({
      serverMode: deps.serverMode,
      broker,
      repliesEnabled: settings.repliesEnabled,
      origin: inbound.origin ?? "webhook",
    }),
    signal: options.signal,
  };
  // Solo cuentas propias (spec §7.3): una de un cliente no responde hasta el App Review y su ADR.
  if (!broker.operatorOwned) return skip(ctx, "replies_off");
  switch (inbound.kind) {
    case "comment":
      return handleComment(ctx);
    case "dm":
      return handleDm(ctx);
    case "echo":
      return handleEcho(ctx);
    default:
      return { outcome: "ignored" };
  }
}

/** Devuelve una conversación a las respuestas automáticas (`ig return`, D14). */
export async function returnConversation(
  deps: { igReplies: Pick<InstagramReplyRepository, "updateConversation"> },
  conversationId: string,
): Promise<IgConversation> {
  const updated = await deps.igReplies.updateConversation(conversationId, {
    state: "auto",
    humanSince: null,
  });
  if (updated === null) {
    throw new AppError("IG_CONVERSATION_NOT_FOUND", "No existe la conversación", {
      details: { conversationId },
    });
  }
  return updated;
}
