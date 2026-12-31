import {
  IG_CONVERSATION_STATES,
  IG_DM_INTENTS,
  IG_EVENT_ORIGINS,
  IG_MESSAGE_DIRECTIONS,
  IG_MESSAGE_KINDS,
  IG_MESSAGE_STATUSES,
  IG_SKIP_REASONS,
  PUBLISH_MODES,
} from "@agentsales/core";
import { z } from "zod";

// Contratos de las respuestas en Instagram (spec F13 §7.4.2, ADR-0049). Solo la forma y topes
// holgados: las reglas con sus mensajes en español son de core.

/** `PUT /listings/:id/instagram-keyword`: la palabra de la propiedad en una cuenta. */
export const igKeywordBodySchema = z
  .object({
    accountId: z.uuid(),
    keyword: z.string().max(100),
    mediaExternalId: z.string().max(200).nullable().optional(),
    replyText: z.string().max(1000).nullable().optional(),
    enabled: z.boolean(),
  })
  .strict();
export type IgKeywordBody = z.infer<typeof igKeywordBodySchema>;

/** `DELETE /listings/:id/instagram-keyword?account=<id>`: sin cuenta, de todas. */
export const igKeywordDeleteQuerySchema = z.object({ account: z.uuid().optional() });

export const igKeywordViewSchema = z.object({
  trigger: z.object({
    id: z.string(),
    accountId: z.string(),
    listingId: z.string(),
    keyword: z.string(),
    mediaExternalId: z.string().nullable(),
    replyText: z.string().nullable(),
    enabled: z.boolean(),
    createdAt: z.coerce.date(),
    updatedAt: z.coerce.date(),
  }),
  preview: z.string(),
  counts: z.object({ replied: z.number(), skipped: z.number(), simulated: z.number() }),
});

/** Las palabras de una propiedad y las cuentas de Instagram por la API donde puede tenerla. */
export const igKeywordListResponseSchema = z.object({
  keywords: z.array(igKeywordViewSchema),
  accounts: z.array(
    z.object({ id: z.string(), displayName: z.string(), repliesEnabled: z.boolean() }),
  ),
});
export type IgKeywordListResponse = z.infer<typeof igKeywordListResponseSchema>;

/** `PUT /accounts/:id/replies` (solo el administrador). */
export const accountRepliesBodySchema = z
  .object({
    enabled: z.boolean(),
    dailyCap: z.number().int().optional(),
    leadsEnabled: z.boolean().optional(),
    signature: z.string().max(100).nullable().optional(),
  })
  .strict();
export type AccountRepliesBody = z.infer<typeof accountRepliesBodySchema>;

export const accountRepliesResponseSchema = z.object({
  accountId: z.string(),
  repliesEnabled: z.boolean(),
  dailyCap: z.number(),
  leadsEnabled: z.boolean(),
  signature: z.string().nullable(),
  /** Los permisos de respuestas que le faltan al token (reconectar con `--respuestas`). */
  missingScopes: z.array(z.string()),
});
export type AccountRepliesResponse = z.infer<typeof accountRepliesResponseSchema>;

/** `GET /brokers/:id/instagram/messages`: el registro de un día de Chile (por defecto, hoy). */
export const igMessagesQuerySchema = z.object({
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  status: z.enum(IG_MESSAGE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** Una fila del registro, sin el texto entrante (lo muestra el detalle de la conversación). */
export const igMessageViewSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  conversationId: z.string().nullable(),
  replyToId: z.string().nullable(),
  direction: z.enum(IG_MESSAGE_DIRECTIONS),
  kind: z.enum(IG_MESSAGE_KINDS),
  origin: z.enum(IG_EVENT_ORIGINS).nullable(),
  triggerId: z.string().nullable(),
  listingId: z.string().nullable(),
  intent: z.enum(IG_DM_INTENTS).nullable(),
  textOut: z.string().nullable(),
  mode: z.enum(PUBLISH_MODES).nullable(),
  status: z.enum(IG_MESSAGE_STATUSES),
  skipReason: z.enum(IG_SKIP_REASONS).nullable(),
  errorCode: z.string().nullable(),
  occurredAt: z.coerce.date(),
  createdAt: z.coerce.date(),
});
export type IgMessageView = z.infer<typeof igMessageViewSchema>;

export const igMessageListResponseSchema = z.object({
  day: z.string(),
  messages: z.array(igMessageViewSchema),
});
export type IgMessageListResponse = z.infer<typeof igMessageListResponseSchema>;

export const igConversationsQuerySchema = z.object({
  state: z.enum(IG_CONVERSATION_STATES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Una conversación: el usuario de Instagram (dato personal, con `leads.manage`), sin el IGSID. */
export const igConversationViewSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  username: z.string().nullable(),
  state: z.enum(IG_CONVERSATION_STATES),
  humanSince: z.coerce.date().nullable(),
  lastInboundAt: z.coerce.date().nullable(),
  listingId: z.string().nullable(),
  leadId: z.string().nullable(),
  updatedAt: z.coerce.date(),
});
export type IgConversationView = z.infer<typeof igConversationViewSchema>;

export const igConversationListResponseSchema = z.object({
  conversations: z.array(igConversationViewSchema),
});
export type IgConversationListResponse = z.infer<typeof igConversationListResponseSchema>;

/** El detalle: la conversación y sus mensajes con el texto entrante (si no se borró a los 90 días). */
export const igConversationDetailResponseSchema = z.object({
  conversation: igConversationViewSchema,
  messages: z.array(igMessageViewSchema.extend({ textIn: z.string().nullable() })),
});
export type IgConversationDetailResponse = z.infer<typeof igConversationDetailResponseSchema>;

export const igConversationResponseSchema = z.object({ conversation: igConversationViewSchema });
export type IgConversationResponse = z.infer<typeof igConversationResponseSchema>;

/** `POST /brokers/:id/instagram/simulate`: un evento inventado, siempre simulado. */
export const igSimulateBodySchema = z
  .object({
    kind: z.enum(["comment", "dm"]),
    text: z.string().min(1).max(1000),
    mediaExternalId: z.string().max(200).optional(),
  })
  .strict();
export type IgSimulateBody = z.infer<typeof igSimulateBodySchema>;

export const igSimulateResponseSchema = z.object({
  /** El evento guardado, o `null` si un comentario no calzó con ninguna palabra (no se guarda). */
  messageId: z.string().nullable(),
  accountId: z.string(),
});
export type IgSimulateResponse = z.infer<typeof igSimulateResponseSchema>;
