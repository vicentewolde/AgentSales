import {
  AppError,
  accessTokenOf,
  assertCan,
  type BrokerRepository,
  chileDateOf,
  chileDateStart,
  effectivePublishMode,
  getKeywordTriggers,
  type IgConversation,
  type IgMessage,
  type InstagramInboundEvent,
  type InstagramMessaging,
  type InstagramReplyRepository,
  ingestInstagramEvents,
  isManualAccount,
  type JobQueue,
  type ListingPageRepository,
  type ListingRepository,
  missingReplyScopes,
  type PlatformAccountRepository,
  type PublishMode,
  removeKeywordTrigger,
  returnConversation,
  setAccountReplies,
  setKeywordTrigger,
} from "@agentsales/core";
import { parseInstagramWebhook } from "@agentsales/publishers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type AppEnv, requireAuth } from "../auth.js";
import {
  type AccountRepliesResponse,
  accountRepliesBodySchema,
  type IgConversationDetailResponse,
  type IgConversationListResponse,
  type IgConversationResponse,
  type IgConversationView,
  type IgKeywordListResponse,
  type IgMessageListResponse,
  type IgMessageView,
  type IgSimulateResponse,
  idParamSchema,
  igConversationsQuerySchema,
  igKeywordBodySchema,
  igKeywordDeleteQuerySchema,
  igMessagesQuerySchema,
  igSimulateBodySchema,
} from "../contracts/index.js";
import { errorJson } from "../errors.js";
import type { ApiAccess } from "../security.js";
import { validated } from "../validation.js";

// Las respuestas en Instagram (spec F13 §7.4.2, ADR-0049): el webhook público de Meta y las rutas
// con sesión de la palabra clave, las respuestas de la cuenta, el registro, las conversaciones y la
// simulación. La API nunca llama a Meta ni a la IA: guarda y encola (D16).

export type InstagramRoutesDeps = {
  igReplies: InstagramReplyRepository;
  listings: Pick<ListingRepository, "get">;
  listingPages: Pick<ListingPageRepository, "get">;
  platformAccounts: Pick<PlatformAccountRepository, "get" | "listByBroker" | "getCredentials">;
  brokers: Pick<BrokerRepository, "findById">;
  queue: JobQueue;
  /** El modo del servidor: `ig simulate` se niega si la marca está en vivo (ADR-0036). */
  publishMode: PublishMode;
  /** El origen del panel (el primero de `allowedOrigins`): arma el enlace de la página pública. */
  access: Pick<ApiAccess, "allowedOrigins">;
  /** Suscribir la cuenta a los avisos del webhook (T15; lo pide el administrador, nunca Claude). */
  igMessaging: Pick<InstagramMessaging, "subscribeAccount">;
  igWebhook: {
    /** `X-Hub-Signature-256` sobre el cuerpo crudo (`createWebhookSignatureVerifier`). */
    verifySignature: (rawBody: Uint8Array, header: string | undefined) => boolean;
    /** El «Verify Token» del panel de Meta (`verifyTokenMatches` con el configurado). */
    verifyToken: (presented: string | undefined) => boolean;
    /** El HMAC del IGSID (`createIgsidHasher`). */
    hashIgsid: (igsid: string) => string;
  };
  now?: () => Date;
};

/** Un aviso de Meta trae hasta 1000 eventos: 1 MB alcanza; más no es de Meta. */
export const MAX_INSTAGRAM_WEBHOOK_BYTES = 1024 * 1024;

const tooLarge = bodyLimit({
  maxSize: MAX_INSTAGRAM_WEBHOOK_BYTES,
  onError: (c) => errorJson(c, 413, "REQUEST_TOO_LARGE", "El pedido es demasiado grande"),
});

const messageView = (m: IgMessage): IgMessageView => ({
  id: m.id,
  accountId: m.accountId,
  conversationId: m.conversationId,
  replyToId: m.replyToId,
  direction: m.direction,
  kind: m.kind,
  origin: m.origin,
  triggerId: m.triggerId,
  listingId: m.listingId,
  intent: m.intent,
  textOut: m.textOut,
  mode: m.mode,
  status: m.status,
  skipReason: m.skipReason,
  errorCode: m.errorCode,
  occurredAt: m.occurredAt,
  createdAt: m.createdAt,
});

const conversationView = (c: IgConversation): IgConversationView => ({
  id: c.id,
  accountId: c.accountId,
  username: c.username,
  state: c.state,
  humanSince: c.humanSince,
  lastInboundAt: c.lastInboundAt,
  listingId: c.listingId,
  leadId: c.leadId,
  updatedAt: c.updatedAt,
});

const publicBase = (deps: Pick<InstagramRoutesDeps, "access">) =>
  (deps.access.allowedOrigins[0] ?? "").replace(/\/$/, "");

/**
 * `GET` y `POST /webhooks/instagram` (D16, ADR-0049 punto 1): la verificación devuelve el
 * `challenge` solo con el token correcto; el aviso exige la firma sobre el cuerpo crudo (401 sin
 * leer nada si falta o no calza) y, bien firmado, responde 200 siempre: guarda los eventos de forma
 * idempotente y encola `ig.event`. Si encolar falla, el evento queda guardado y lo retoma la
 * consulta del worker.
 */
export function instagramWebhookRoutes(deps: InstagramRoutesDeps) {
  return new Hono<AppEnv>()
    .get("/instagram", (c) => {
      const mode = c.req.query("hub.mode");
      const challenge = c.req.query("hub.challenge") ?? "";
      if (
        mode !== "subscribe" ||
        !/^[0-9A-Za-z_-]{1,200}$/.test(challenge) ||
        !deps.igWebhook.verifyToken(c.req.query("hub.verify_token"))
      ) {
        return errorJson(c, 403, "FORBIDDEN", "Verificación del webhook rechazada");
      }
      return c.text(challenge, 200);
    })
    .post("/instagram", tooLarge, async (c) => {
      const raw = new Uint8Array(await c.req.arrayBuffer());
      if (!deps.igWebhook.verifySignature(raw, c.req.header("x-hub-signature-256"))) {
        return errorJson(c, 401, "AUTH_INVALID", "Firma del webhook inválida");
      }
      let body: unknown = null;
      try {
        body = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        // Bien firmado pero ilegible: se responde 200 igual (Meta no lo arreglará reintentando).
      }
      const now = (deps.now ?? (() => new Date()))();
      const events: InstagramInboundEvent[] = parseInstagramWebhook(body, now);
      const { created } = await ingestInstagramEvents(
        {
          igReplies: deps.igReplies,
          platformAccounts: deps.platformAccounts,
          hashIgsid: deps.igWebhook.hashIgsid,
        },
        events,
        "webhook",
      );
      for (const messageId of created) {
        await deps.queue.enqueue("ig.event", { messageId }).catch(() => null);
      }
      return c.text("EVENT_RECEIVED", 200);
    });
}

/** `GET`, `PUT` y `DELETE /listings/:id/instagram-keyword` (la propiedad ya pasó por `ownedBy`). */
export function listingInstagramRoutes(deps: InstagramRoutesDeps) {
  const keywordDeps = { ...deps, publicBaseUrl: publicBase(deps) };
  const listFor = async (listingId: string, actor: ReturnType<typeof requireAuth>["user"]) => {
    const keywords = await getKeywordTriggers(keywordDeps, actor, listingId);
    const listing = await deps.listings.get(listingId);
    const accounts =
      listing === null
        ? []
        : (await deps.platformAccounts.listByBroker(listing.brokerId, "instagram")).filter(
            (account) => !isManualAccount(account) && account.status === "connected",
          );
    const settings = await Promise.all(
      accounts.map((account) => deps.igReplies.getAccountSettings(account.id)),
    );
    const body: IgKeywordListResponse = {
      keywords,
      accounts: accounts.map((account, index) => ({
        id: account.id,
        displayName: account.displayName,
        repliesEnabled: settings[index]?.repliesEnabled ?? false,
      })),
    };
    return body;
  };
  return new Hono<AppEnv>()
    .get("/:id/instagram-keyword", validated("param", idParamSchema), async (c) => {
      const body = await listFor(c.req.valid("param").id, requireAuth(c).user);
      return c.json(body, 200);
    })
    .put(
      "/:id/instagram-keyword",
      validated("param", idParamSchema),
      validated("json", igKeywordBodySchema),
      async (c) => {
        const actor = requireAuth(c).user;
        const listingId = c.req.valid("param").id;
        await setKeywordTrigger(keywordDeps, actor, { listingId, ...c.req.valid("json") });
        return c.json(await listFor(listingId, actor), 200);
      },
    )
    .delete(
      "/:id/instagram-keyword",
      validated("param", idParamSchema),
      validated("query", igKeywordDeleteQuerySchema),
      async (c) => {
        const actor = requireAuth(c).user;
        const listingId = c.req.valid("param").id;
        await removeKeywordTrigger(keywordDeps, actor, listingId, c.req.valid("query").account);
        return c.json(await listFor(listingId, actor), 200);
      },
    );
}

/** `GET` y `PUT /accounts/:id/replies` (la cuenta ya pasó por `ownedBy`; cambiar, el administrador). */
export function accountRepliesRoutes(deps: InstagramRoutesDeps) {
  const view = async (accountId: string): Promise<AccountRepliesResponse> => {
    const account = await deps.platformAccounts.get(accountId);
    const settings = await deps.igReplies.getAccountSettings(accountId);
    if (account === null || settings === null) {
      throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta");
    }
    return { ...settings, missingScopes: missingReplyScopes(account) };
  };
  return (
    new Hono<AppEnv>()
      .get("/:id/replies", validated("param", idParamSchema), async (c) => {
        const accountId = c.req.valid("param").id;
        const account = await deps.platformAccounts.get(accountId);
        if (account === null) throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta");
        assertCan(requireAuth(c).user, "broker.view", account.brokerId);
        return c.json(await view(accountId), 200);
      })
      // F13-T15: suscribe la cuenta a `comments` y `messages` del webhook (habla con Meta; no publica).
      .post("/:id/replies/subscribe", validated("param", idParamSchema), async (c) => {
        const accountId = c.req.valid("param").id;
        const account = await deps.platformAccounts.get(accountId);
        if (account === null) throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta");
        assertCan(requireAuth(c).user, "accounts.manage", account.brokerId);
        if (account.platform !== "instagram" || isManualAccount(account)) {
          throw new AppError(
            "IG_ACCOUNT_INVALID",
            "Solo una cuenta de Instagram conectada por la API se suscribe al webhook",
          );
        }
        const token = accessTokenOf(await deps.platformAccounts.getCredentials(account.id));
        await deps.igMessaging.subscribeAccount(token, account.externalAccountId, [
          "comments",
          "messages",
        ]);
        return c.json(await view(accountId), 200);
      })
      .put(
        "/:id/replies",
        validated("param", idParamSchema),
        validated("json", accountRepliesBodySchema),
        async (c) => {
          const accountId = c.req.valid("param").id;
          await setAccountReplies(deps, requireAuth(c).user, accountId, c.req.valid("json"));
          return c.json(await view(accountId), 200);
        },
      )
  );
}

/**
 * Bajo `/brokers/:id` (el corredor ya pasó por `ownedBy`): el registro del día, las conversaciones
 * y la simulación. El registro y las conversaciones piden `leads.manage` (datos de terceros).
 */
export function brokerInstagramRoutes(deps: InstagramRoutesDeps) {
  return new Hono<AppEnv>()
    .get(
      "/:id/instagram/messages",
      validated("param", idParamSchema),
      validated("query", igMessagesQuerySchema),
      async (c) => {
        const brokerId = c.req.valid("param").id;
        assertCan(requireAuth(c).user, "leads.manage", brokerId);
        const { day: requested, status, limit } = c.req.valid("query");
        const day = requested ?? chileDateOf((deps.now ?? (() => new Date()))());
        const from = chileDateStart(day);
        const to = new Date(from.getTime() + 36 * 3600 * 1000);
        const next = chileDateStart(chileDateOf(to));
        const messages = await deps.igReplies.listMessages(
          { brokerId, from, to: next, ...(status === undefined ? {} : { status }) },
          limit,
        );
        const body: IgMessageListResponse = { day, messages: messages.map(messageView) };
        return c.json(body, 200);
      },
    )
    .get(
      "/:id/instagram/conversations",
      validated("param", idParamSchema),
      validated("query", igConversationsQuerySchema),
      async (c) => {
        const brokerId = c.req.valid("param").id;
        assertCan(requireAuth(c).user, "leads.manage", brokerId);
        const { state, limit } = c.req.valid("query");
        const conversations = await deps.igReplies.listConversations(
          { brokerId, ...(state === undefined ? {} : { state }) },
          limit,
        );
        const body: IgConversationListResponse = {
          conversations: conversations.map(conversationView),
        };
        return c.json(body, 200);
      },
    )
    .post(
      "/:id/instagram/simulate",
      validated("param", idParamSchema),
      validated("json", igSimulateBodySchema),
      async (c) => {
        const brokerId = c.req.valid("param").id;
        assertCan(requireAuth(c).user, "listings.manage", brokerId);
        const broker = await deps.brokers.findById(brokerId);
        if (broker === null) throw new AppError("BROKER_NOT_FOUND", "No existe el corredor");
        // Con la marca en vivo no se simula (ADR-0036): la simulación es para probar y la demo.
        if (effectivePublishMode(deps.publishMode, broker) === "live") {
          throw new AppError(
            "PUBLISH_MODE_MISMATCH",
            "La marca está en vivo: ig simulate solo corre con la marca en simulación",
          );
        }
        const account = (await deps.platformAccounts.listByBroker(brokerId, "instagram")).find(
          (a) => !isManualAccount(a) && a.status === "connected",
        );
        if (account === undefined) {
          throw new AppError(
            "ACCOUNT_NOT_CONNECTED",
            "El corredor no tiene una cuenta de Instagram conectada por la API",
          );
        }
        const { kind, text, mediaExternalId } = c.req.valid("json");
        const now = (deps.now ?? (() => new Date()))();
        const id = `simulado-${crypto.randomUUID()}`;
        // Una persona inventada fija por corredor, para seguir la conversación entre simulaciones.
        const personId = `persona-simulada-${brokerId.slice(0, 8)}`;
        const event: InstagramInboundEvent =
          kind === "comment"
            ? {
                kind: "comment",
                accountExternalId: account.externalAccountId,
                commentId: id,
                fromId: personId,
                fromUsername: "persona.simulada",
                text,
                mediaId: mediaExternalId ?? null,
                occurredAt: now,
              }
            : {
                kind: "dm",
                accountExternalId: account.externalAccountId,
                mid: id,
                personId,
                text,
                isEcho: false,
                occurredAt: now,
              };
        const { created } = await ingestInstagramEvents(
          {
            igReplies: deps.igReplies,
            platformAccounts: deps.platformAccounts,
            hashIgsid: deps.igWebhook.hashIgsid,
          },
          [event],
          "simulate",
        );
        const messageId = created[0] ?? null;
        if (messageId !== null) await deps.queue.enqueue("ig.event", { messageId });
        const body: IgSimulateResponse = { messageId, accountId: account.id };
        return c.json(body, 200);
      },
    );
}

/** `/instagram/conversations/:id` (ya pasó por `ownedBy`): el detalle y devolverla. */
export function instagramConversationRoutes(deps: InstagramRoutesDeps) {
  const load = async (id: string, c: Parameters<typeof requireAuth>[0]) => {
    const conversation = await deps.igReplies.getConversation(id);
    if (conversation === null) {
      throw new AppError("IG_CONVERSATION_NOT_FOUND", "No existe la conversación");
    }
    assertCan(requireAuth(c).user, "leads.manage", conversation.brokerId);
    return conversation;
  };
  return new Hono<AppEnv>()
    .get("/conversations/:id", validated("param", idParamSchema), async (c) => {
      const conversation = await load(c.req.valid("param").id, c);
      const messages = await deps.igReplies.listMessages(
        { brokerId: conversation.brokerId, conversationId: conversation.id },
        100,
      );
      const body: IgConversationDetailResponse = {
        conversation: conversationView(conversation),
        messages: messages.map((m) => ({ ...messageView(m), textIn: m.textIn })),
      };
      c.header("cache-control", "no-store");
      return c.json(body, 200);
    })
    .post("/conversations/:id/return", validated("param", idParamSchema), async (c) => {
      const conversation = await load(c.req.valid("param").id, c);
      const updated = await returnConversation(deps, conversation.id);
      const body: IgConversationResponse = { conversation: conversationView(updated) };
      return c.json(body, 200);
    });
}
