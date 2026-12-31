import type { PublishMode } from "../enums.js";
import type {
  IgAccountSettings,
  IgConversation,
  IgConversationState,
  IgDmIntent,
  IgEventOrigin,
  IgKeywordTrigger,
  IgMessage,
  IgMessageKind,
  IgMessageStatus,
  IgSkipReason,
} from "../instagram-replies.js";
import type { LlmUsage } from "../llm-usage.js";

/** Una palabra por guardar: una por propiedad y cuenta (la del mismo par se reemplaza). */
export type IgKeywordTriggerInput = Omit<IgKeywordTrigger, "id" | "createdAt" | "updatedAt">;

/** Un evento que llegó, por guardar (idempotente por cuenta y `externalId`). */
export type IgInboundInput = {
  brokerId: string;
  accountId: string;
  conversationId: string | null;
  kind: Extract<IgMessageKind, "comment" | "dm" | "echo">;
  origin: IgEventOrigin;
  externalId: string;
  mediaExternalId: string | null;
  triggerId: string | null;
  listingId: string | null;
  textIn: string | null;
  occurredAt: Date;
};

/** Lo que sale (o se habría mandado) en respuesta a un evento: uno solo por evento. */
export type IgOutboundInput = {
  brokerId: string;
  accountId: string;
  conversationId: string | null;
  replyToId: string;
  kind: Extract<IgMessageKind, "private_reply" | "dm_reply" | "handoff">;
  triggerId: string | null;
  listingId: string | null;
  intent: IgDmIntent | null;
  textOut: string;
  mode: PublishMode;
  status: Extract<IgMessageStatus, "simulated" | "sending">;
};

export type IgMessagePatch = {
  status?: IgMessageStatus;
  skipReason?: IgSkipReason | null;
  externalId?: string | null;
  errorCode?: string | null;
  intent?: IgDmIntent | null;
  listingId?: string | null;
  conversationId?: string | null;
};

export type IgConversationPatch = {
  state?: IgConversationState;
  humanSince?: Date | null;
  listingId?: string | null;
  leadId?: string | null;
};

/** Para contar lo que salió: por cuenta o conversación, desde una fecha. */
export type IgOutboundCount = {
  accountId?: string;
  conversationId?: string;
  triggerId?: string;
  kinds?: readonly IgMessageKind[];
  statuses: readonly IgMessageStatus[];
  mode?: PublishMode;
  since?: Date;
  /** Hasta esta fecha (excluida). */
  until?: Date;
};

export type IgMessageFilters = {
  brokerId: string;
  from?: Date;
  to?: Date;
  status?: IgMessageStatus;
  conversationId?: string;
};

/**
 * Las respuestas en Instagram (spec F13 §7.4.3): palabras, ajustes de la cuenta, conversaciones y el
 * registro. El IGSID, el usuario y el texto entrante se guardan cifrados (el repositorio recibe el
 * `SecretBox`); aquí se ven en claro. Errores (`AppError`):
 * - `upsertTrigger` con una palabra ya usada en la cuenta y el mismo alcance → `IG_KEYWORD_TAKEN`;
 * - fallo de conexión → `DB_UNAVAILABLE`, reintentable.
 */
export interface InstagramReplyRepository {
  /** La cuenta de Instagram (por la API o no) cuyo id de Meta es `externalAccountId`. */
  accountIdByInstagramUser(externalAccountId: string): Promise<string | null>;
  /** Las propiedades del corredor con la página pública encendida (D13). */
  listingIdsWithPage(brokerId: string): Promise<string[]>;

  listTriggersByListing(listingId: string): Promise<IgKeywordTrigger[]>;
  listTriggersByAccount(accountId: string): Promise<IgKeywordTrigger[]>;
  getTrigger(id: string): Promise<IgKeywordTrigger | null>;
  /** Crea o reemplaza la palabra de `(listingId, accountId)`. */
  upsertTrigger(input: IgKeywordTriggerInput): Promise<IgKeywordTrigger>;
  deleteTrigger(id: string): Promise<boolean>;

  /** Los ajustes de una cuenta; `null` si la cuenta no existe. */
  getAccountSettings(accountId: string): Promise<IgAccountSettings | null>;
  setAccountSettings(
    accountId: string,
    settings: Omit<IgAccountSettings, "accountId">,
  ): Promise<IgAccountSettings | null>;
  /** Las cuentas con las respuestas encendidas (las que consulta `ig.poll`). */
  listRepliesEnabledAccountIds(): Promise<string[]>;

  /**
   * La conversación de `(accountId, igsidHash)`, creada si no existía. Con `username`, lo guarda;
   * con `inboundAt`, adelanta `lastInboundAt` (nunca lo atrasa).
   */
  upsertConversation(input: {
    brokerId: string;
    accountId: string;
    igsidHash: string;
    igsid: string;
    username: string | null;
    inboundAt: Date | null;
  }): Promise<IgConversation>;
  getConversation(id: string): Promise<IgConversation | null>;
  updateConversation(id: string, patch: IgConversationPatch): Promise<IgConversation | null>;
  listConversations(
    filters: { brokerId: string; state?: IgConversationState },
    limit: number,
  ): Promise<IgConversation[]>;

  /** Guarda lo que llegó; `created: false` si ya estaba (aviso repetido, o webhook y consulta). */
  insertInbound(input: IgInboundInput): Promise<{ message: IgMessage; created: boolean }>;
  /** Guarda lo que sale; `created: false` (con la existente) si ese evento ya tenía respuesta. */
  insertOutbound(input: IgOutboundInput): Promise<{ message: IgMessage; created: boolean }>;
  getMessage(id: string): Promise<IgMessage | null>;
  /** Lo que salió por `externalId` en la cuenta (para reconocer el eco de un mensaje propio). */
  findOutboundByExternalId(accountId: string, externalId: string): Promise<IgMessage | null>;
  /** Si ya hay un evento de entrada de la cuenta con ese id de Meta (para no pedir su detalle). */
  knownInboundIds(accountId: string, externalIds: readonly string[]): Promise<string[]>;
  updateMessage(id: string, patch: IgMessagePatch): Promise<IgMessage | null>;
  /** Anota el gasto de IA de clasificar un mensaje (se suma al del corredor). */
  setLlmUsage(id: string, usage: LlmUsage): Promise<void>;
  countOutbound(filters: IgOutboundCount): Promise<number>;
  /** Lo que salió por una palabra a una persona (su conversación), desde una fecha. */
  countPrivateReplies(filters: {
    triggerId: string;
    conversationId: string;
    statuses: readonly IgMessageStatus[];
    mode: PublishMode;
    since: Date;
  }): Promise<number>;
  listMessages(filters: IgMessageFilters, limit: number): Promise<IgMessage[]>;
  /** Cuántos comentarios de una palabra quedaron en cada estado, y lo que salió por ella. */
  triggerCounts(triggerId: string): Promise<{
    inbound: Partial<Record<IgMessageStatus, number>>;
    outbound: Partial<Record<IgMessageStatus, number>>;
  }>;
  /** Eventos de entrada que siguen `received` desde antes de `before` (para retomarlos). */
  listReceivedBefore(before: Date, limit: number): Promise<string[]>;
  /** Borra el texto entrante anterior a `before` (90 días); devuelve cuántos. */
  eraseInboundTextBefore(before: Date): Promise<number>;
}
