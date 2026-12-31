import { z } from "zod";
import type { PublishMode } from "./enums.js";
import type { PublicListing } from "./listing-page.js";
import { effectivePublishMode, type PublishModeBroker } from "./publish-mode.js";

// Respuestas en Instagram (spec F13 §7, ADR-0049): un comentario con la palabra clave de una
// propiedad recibe una respuesta privada con el enlace a su página pública, y las preguntas por
// mensaje directo se responden con los datos públicos de la propiedad. Aquí, lo puro: la palabra,
// las reglas de responder o saltar, el modo con las tres llaves y las plantillas de los textos.

/** De dónde vino un evento de Instagram: el webhook firmado, la consulta del worker o `ig simulate`. */
export const IG_EVENT_ORIGINS = ["webhook", "poll", "simulate"] as const;
export type IgEventOrigin = (typeof IG_EVENT_ORIGINS)[number];

/** `in`: lo que llegó de Instagram (comentario, mensaje, eco); `out`: lo que mandó el sistema. */
export const IG_MESSAGE_DIRECTIONS = ["in", "out"] as const;
export type IgMessageDirection = (typeof IG_MESSAGE_DIRECTIONS)[number];

/**
 * `comment` y `dm` entran; `echo` es un mensaje que la propia cuenta mandó (el sistema o el corredor
 * a mano, D14); `private_reply`, `dm_reply` y `handoff` («te paso con…») salen.
 */
export const IG_MESSAGE_KINDS = [
  "comment",
  "dm",
  "echo",
  "private_reply",
  "dm_reply",
  "handoff",
] as const;
export type IgMessageKind = (typeof IG_MESSAGE_KINDS)[number];

/**
 * Lo que entra queda `received` y pasa a `processed` o `skipped`; lo que sale queda `simulated`, o
 * `sending` mientras se llama a Meta y después `sent`, `failed` u `outcome_unknown` (pudo haber
 * salido: nunca se reintenta solo, D10).
 */
export const IG_MESSAGE_STATUSES = [
  "received",
  "processed",
  "skipped",
  "simulated",
  "sending",
  "sent",
  "failed",
  "outcome_unknown",
] as const;
export type IgMessageStatus = (typeof IG_MESSAGE_STATUSES)[number];

/** Por qué no se respondió (spec F13 §7.4.3). */
export const IG_SKIP_REASONS = [
  "cap",
  "conversation_cap",
  "duplicate",
  "window_expired",
  "comment_too_old",
  "page_off",
  "trigger_off",
  "own_account",
  "human_conversation",
  "replies_off",
] as const;
export type IgSkipReason = (typeof IG_SKIP_REASONS)[number];

/** `auto`: el sistema responde; `human`: la conversación espera al corredor (D14). */
export const IG_CONVERSATION_STATES = ["auto", "human"] as const;
export type IgConversationState = (typeof IG_CONVERSATION_STATES)[number];

/** Las clases de una pregunta por mensaje directo (D12): una lista cerrada. */
export const IG_DM_INTENTS = [
  "price",
  "bedrooms",
  "bathrooms",
  "area",
  "parking",
  "location",
  "availability",
  "link",
  "greeting",
  "other",
] as const;
export type IgDmIntent = (typeof IG_DM_INTENTS)[number];

/** Lo que devuelve la IA al clasificar un mensaje (D12): la clase y el idioma, nada más. */
export const igDmClassificationSchema = z
  .object({
    intent: z.enum(IG_DM_INTENTS),
    language: z.enum(["es", "en", "other"]),
  })
  .strict();
export type IgDmClassification = z.infer<typeof igDmClassificationSchema>;

// ── Reglas (D10, spec §7.2) ─────────────────────────────────────────────

/** Un comentario se responde solo dentro de 7 días desde que se escribió (regla de Meta). */
export const IG_COMMENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Una respuesta privada por persona y palabra cada 30 días. */
export const IG_PERSON_KEYWORD_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
/** La ventana de mensajería de Meta: 24 h desde el último mensaje de la persona. */
export const IG_MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Una conversación que pasó al corredor queda callada 7 días o hasta `ig return` (D14). */
export const IG_HUMAN_SILENCE_MS = 7 * 24 * 60 * 60 * 1000;
/** Respuestas automáticas por conversación al día de Chile. */
export const IG_CONVERSATION_DAILY_CAP = 3;
/** Tope diario por cuenta, por defecto (P5 del operador: 30) y sus límites. */
export const IG_DEFAULT_DAILY_CAP = 30;
export const IG_DAILY_CAP_MIN = 1;
export const IG_DAILY_CAP_MAX = 200;
/** El texto propio de una palabra: hasta 600 caracteres, para quedar bajo los 1000 bytes de Meta. */
export const IG_REPLY_TEXT_MAX = 600;
/** El tope de un mensaje de Instagram (Send API): 1000 bytes en UTF-8. */
export const IG_MESSAGE_MAX_BYTES = 1000;
/** El texto entrante se borra a los 90 días (ADR-0049 punto 5). */
export const IG_INBOUND_TEXT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** Los dos permisos que piden las respuestas (D7), además de `instagram_business_basic`. */
export const INSTAGRAM_COMMENTS_SCOPE = "instagram_business_manage_comments";
export const INSTAGRAM_MESSAGES_SCOPE = "instagram_business_manage_messages";
export const INSTAGRAM_REPLY_SCOPES = [INSTAGRAM_COMMENTS_SCOPE, INSTAGRAM_MESSAGES_SCOPE] as const;

// ── La palabra clave ────────────────────────────────────────────────────

/** Una palabra normalizada: 2 a 30 letras o números, sin tildes ni espacios. */
export const IG_KEYWORD_PATTERN = /^[a-z0-9]{2,30}$/;

/** Minúsculas y sin tildes (`HUELQUÉN` → `huelquen`; la ñ queda como n). */
const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/**
 * La palabra como se guarda y se compara (spec §7.4.3): sin espacios alrededor, minúsculas y sin
 * tildes. `null` si no es una sola palabra de 2 a 30 letras o números.
 */
export function normalizeKeyword(raw: string): string | null {
  const folded = fold(raw.trim());
  return IG_KEYWORD_PATTERN.test(folded) ? folded : null;
}

/**
 * Si el comentario contiene la palabra (ya normalizada) como palabra completa, sin importar
 * mayúsculas, tildes ni la puntuación de alrededor: «¡Casa!» y «quiero la CASA» calzan con `casa`;
 * «casas» o «micasa», no.
 */
export function commentMatches(text: string, keyword: string): boolean {
  if (!IG_KEYWORD_PATTERN.test(keyword)) return false;
  return fold(text)
    .split(/[^a-z0-9]+/)
    .includes(keyword);
}

// ── El modo con las tres llaves (D9) ────────────────────────────────────

/**
 * El modo de un mensaje automático (D9, ADR-0049 punto 4): sale de verdad solo si el modo de la
 * marca es `live` (servidor en `live`, marca encendida y propia: `effectivePublishMode`, ADR-0036)
 * **y** la cuenta tiene las respuestas encendidas. Un evento de `ig simulate` es siempre `dry-run`.
 */
export function igReplyMode(input: {
  serverMode: PublishMode;
  broker: PublishModeBroker;
  repliesEnabled: boolean;
  origin: IgEventOrigin;
}): PublishMode {
  if (input.origin === "simulate" || !input.repliesEnabled) return "dry-run";
  return effectivePublishMode(input.serverMode, input.broker);
}

// ── Decidir sobre un comentario (F13-T07) ───────────────────────────────

export type CommentReplyInput = {
  /** El IGSID de quien comentó y el id de la cuenta: si son el mismo, es la propia cuenta. */
  fromId: string;
  accountExternalId: string;
  commentedAt: Date;
  now: Date;
  triggerEnabled: boolean;
  /** La página pública encendida y la propiedad disponible (`publicListingView(...).available`). */
  pageAvailable: boolean;
  /** La conversación con esa persona está con el corredor (y no han pasado 7 días). */
  humanConversation: boolean;
  /** Ya recibió una respuesta privada por esta palabra en los últimos 30 días. */
  alreadyRepliedRecently: boolean;
  /** Mensajes automáticos de la cuenta hoy (en el mismo modo) y su tope. */
  sentToday: number;
  dailyCap: number;
};

export type CommentReplyDecision = { action: "reply" } | { action: "skip"; reason: IgSkipReason };

/**
 * Si se responde un comentario que calzó con una palabra (spec §7.2, D10), en este orden: la
 * propia cuenta, la palabra apagada, la página apagada o no disponible, más de 7 días, conversación
 * con el corredor, ya respondido a esa persona por esa palabra en 30 días y el tope diario.
 */
export function decideCommentReply(input: CommentReplyInput): CommentReplyDecision {
  const skip = (reason: IgSkipReason): CommentReplyDecision => ({ action: "skip", reason });
  if (input.fromId === input.accountExternalId) return skip("own_account");
  if (!input.triggerEnabled) return skip("trigger_off");
  if (!input.pageAvailable) return skip("page_off");
  if (input.now.getTime() - input.commentedAt.getTime() > IG_COMMENT_MAX_AGE_MS) {
    return skip("comment_too_old");
  }
  if (input.humanConversation) return skip("human_conversation");
  if (input.alreadyRepliedRecently) return skip("duplicate");
  if (input.sentToday >= input.dailyCap) return skip("cap");
  return { action: "reply" };
}

/** Si una conversación sigue con el corredor: `human` y sin cumplir los 7 días (D14). */
export function conversationIsHuman(
  conversation: { state: IgConversationState; humanSince: Date | null },
  now: Date,
): boolean {
  if (conversation.state !== "human") return false;
  if (conversation.humanSince === null) return true;
  return now.getTime() - conversation.humanSince.getTime() < IG_HUMAN_SILENCE_MS;
}

// ── Los textos (D15, D17) ───────────────────────────────────────────────

/** Lo que se agrega a la primera respuesta automática de cada conversación (D15, P4). */
export const IG_AUTOMATIC_NOTE = "(respuesta automática)";

/** La respuesta privada por defecto (D17). */
export const IG_DEFAULT_PRIVATE_REPLY =
  "¡Hola! Aquí está el recorrido de {titulo}: {enlace} Si tienes preguntas, escríbeme por aquí. (respuesta automática)";

/** Bytes en UTF-8 de un texto, sin `TextEncoder` (core no carga tipos del DOM ni de Node). */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * Valida un texto propio de respuesta privada: hasta 600 caracteres y con `{enlace}` (sin el enlace
 * la respuesta no sirve). `null` si sirve; si no, el motivo.
 */
export function replyTextProblem(text: string): string | null {
  if (text.trim() === "") return "El texto está vacío";
  if (text.length > IG_REPLY_TEXT_MAX) return `El texto pasa de ${IG_REPLY_TEXT_MAX} caracteres`;
  if (!text.includes("{enlace}")) return "El texto tiene que incluir {enlace}";
  return null;
}

/** La respuesta privada: la plantilla (la propia o la por defecto) con el título y el enlace. */
export function renderPrivateReply(
  template: string | null,
  values: { title: string; link: string },
): string {
  return (template ?? IG_DEFAULT_PRIVATE_REPLY)
    .replaceAll("{titulo}", values.title)
    .replaceAll("{enlace}", values.link);
}

/** «Gracias por escribir. Le paso tu pregunta a {corredor} y te responde pronto.» (D17). */
export const handoffText = (brokerName: string): string =>
  `Gracias por escribir. Le paso tu pregunta a ${brokerName} y te responde pronto.`;

/**
 * Agrega «(respuesta automática)» si es la primera respuesta de la conversación y el texto todavía
 * no lo dice (D15).
 */
export function withAutomaticNote(text: string, first: boolean): string {
  if (!first || text.includes(IG_AUTOMATIC_NOTE)) return text;
  return `${text} ${IG_AUTOMATIC_NOTE}`;
}

const attributeValue = (view: Extract<PublicListing, { available: true }>, key: string) =>
  view.attributes.find((attribute) => attribute.key === key)?.value ?? null;

/**
 * La respuesta a una pregunta con los datos de la página pública (D12): solo lo que entrega
 * `publicListingView` (nunca `internalNotes`, el número de departamento ni la dirección sin
 * `showExactAddress`). `null` si la clase es `other` o falta el dato: entonces se pasa al corredor.
 * Con la propiedad no disponible, solo la disponibilidad tiene respuesta.
 */
export function answerFromListing(
  intent: IgDmIntent,
  view: PublicListing,
  link: string,
): string | null {
  if (!view.available) {
    return intent === "availability"
      ? "Gracias por escribir. Esta propiedad ya no está disponible."
      : null;
  }
  const more = `Más fotos y detalles: ${link}`;
  switch (intent) {
    case "price":
      return `El precio de ${view.title} es ${view.price.formatted}. ${more}`;
    case "bedrooms": {
      const value = attributeValue(view, "dormitorios");
      return value === null ? null : `${view.title} tiene ${value} dormitorios. ${more}`;
    }
    case "bathrooms": {
      const value = attributeValue(view, "banos");
      return value === null ? null : `${view.title} tiene ${value} baños. ${more}`;
    }
    case "area": {
      const parts = [
        ["sup_util_m2", "útil"],
        ["sup_total_m2", "total"],
        ["sup_terreno_m2", "de terreno"],
      ]
        .map(([key, label]) => {
          const value = attributeValue(view, key as string);
          return value === null ? null : `${value} ${label}`;
        })
        .filter((part): part is string => part !== null);
      return parts.length === 0
        ? null
        : `${view.title} tiene una superficie de ${parts.join(", ")}. ${more}`;
    }
    case "parking": {
      const value = attributeValue(view, "estacionamientos");
      return value === null ? null : `${view.title} tiene ${value} estacionamientos. ${more}`;
    }
    case "location": {
      const place = [view.comuna, view.region].filter((part): part is string => !!part).join(", ");
      if (place === "") return null;
      const address =
        view.address === null
          ? "La dirección exacta se entrega al coordinar la visita."
          : `La dirección es ${view.address}.`;
      return `${view.title} está en ${place}. ${address} ${more}`;
    }
    case "availability":
      return `Sí, ${view.title} sigue disponible. ${more}`;
    case "link":
      return `Aquí está la página de ${view.title}, con fotos y detalles: ${link}`;
    case "greeting":
      return `¡Hola! Te cuento sobre ${view.title}: puedes preguntarme el precio, los dormitorios, la superficie o la ubicación. ${more}`;
    case "other":
      return null;
  }
}

/** La propiedad que se nombra en un mensaje: `/p/<nombre>` dentro del texto (D13). */
export function pageSlugInText(text: string): string | null {
  const match = /\/p\/([a-z0-9]+(?:-[a-z0-9]+)*)/i.exec(text);
  return match?.[1]?.toLowerCase() ?? null;
}

// ── Entidades (spec §7.4.3) ─────────────────────────────────────────────

/** Una palabra clave de una propiedad en una cuenta (`ig_keyword_triggers`). */
export type IgKeywordTrigger = {
  id: string;
  brokerId: string;
  /** La cuenta de Instagram que responde. */
  accountId: string;
  listingId: string;
  /** Normalizada (`normalizeKeyword`). */
  keyword: string;
  /** El post o reel al que se limita; `null`: todos los posts de la cuenta. */
  mediaExternalId: string | null;
  /** Plantilla propia con `{titulo}` y `{enlace}`; `null`: la por defecto. */
  replyText: string | null;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/** Las respuestas de una cuenta (`platform_accounts.replies_*`, la tercera llave de D9). */
export type IgAccountSettings = {
  accountId: string;
  repliesEnabled: boolean;
  dailyCap: number;
  /** Anotar como interesado a quien comentó (P3, apagado por defecto hasta la revisión legal). */
  leadsEnabled: boolean;
  /** Con qué nombre firma «te paso con…» (P2: «Vicente»); `null`: el nombre del corredor. */
  signature: string | null;
};

/** El nombre con que firma una cuenta: 1 a 40 caracteres. */
export const IG_SIGNATURE_MAX = 40;

/** Una conversación con una persona (`ig_conversations`); el IGSID y el usuario van cifrados. */
export type IgConversation = {
  id: string;
  brokerId: string;
  accountId: string;
  igsidHash: string;
  /** En claro solo en memoria (para responder); en la base, cifrado. */
  igsid: string;
  username: string | null;
  leadId: string | null;
  listingId: string | null;
  state: IgConversationState;
  humanSince: Date | null;
  lastInboundAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Una fila del registro (`ig_messages`): lo que entró y lo que salió (o se habría mandado). */
export type IgMessage = {
  id: string;
  brokerId: string;
  accountId: string;
  conversationId: string | null;
  /** En lo que sale: el evento que lo provocó (uno solo por evento). */
  replyToId: string | null;
  direction: IgMessageDirection;
  kind: IgMessageKind;
  origin: IgEventOrigin | null;
  /** Id de Meta: el del comentario, el `mid` del mensaje o el del mensaje enviado. */
  externalId: string | null;
  /** En un comentario: el post o reel comentado. */
  mediaExternalId: string | null;
  triggerId: string | null;
  listingId: string | null;
  intent: IgDmIntent | null;
  /** Lo que escribió la persona (descifrado; `null` si se borró a los 90 días o no tenía). */
  textIn: string | null;
  /** Lo que mandó o habría mandado el sistema. */
  textOut: string | null;
  mode: PublishMode | null;
  status: IgMessageStatus;
  skipReason: IgSkipReason | null;
  errorCode: string | null;
  /** Cuándo pasó en Instagram (lo que entró) o cuándo se decidió (lo que salió). */
  occurredAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

/** Un evento de Instagram ya leído del webhook o de la consulta, antes de guardarlo. */
export type InstagramInboundEvent =
  | {
      kind: "comment";
      /** El id de la cuenta profesional (`entry[].id`). */
      accountExternalId: string;
      commentId: string;
      fromId: string;
      fromUsername: string | null;
      text: string;
      mediaId: string | null;
      occurredAt: Date;
    }
  | {
      kind: "dm";
      accountExternalId: string;
      mid: string;
      /** La persona (en un eco, quien recibió el mensaje). */
      personId: string;
      text: string | null;
      /** Lo mandó la propia cuenta (el sistema o el corredor a mano). */
      isEcho: boolean;
      occurredAt: Date;
    };

// ── Textos para la CLI y el panel ───────────────────────────────────────

/** El texto de cada estado del registro. */
export const IG_STATUS_TEXT: Readonly<Record<IgMessageStatus, string>> = {
  received: "por procesar",
  processed: "procesado",
  skipped: "saltado",
  simulated: "simulado",
  sending: "enviándose",
  sent: "enviado",
  failed: "falló",
  outcome_unknown: "no se sabe si salió",
};

/** Por qué no se respondió, en palabras. */
export const IG_SKIP_TEXT: Readonly<Record<IgSkipReason, string>> = {
  cap: "tope diario de la cuenta",
  conversation_cap: "tope de la conversación (3 al día)",
  duplicate: "ya se le respondió por esa palabra",
  window_expired: "pasaron más de 24 h",
  comment_too_old: "comentario de más de 7 días",
  page_off: "la página pública está apagada",
  trigger_off: "la palabra está apagada",
  own_account: "lo escribió la propia cuenta",
  human_conversation: "la conversación es tuya",
  replies_off: "la cuenta no puede responder",
};

/** Qué es cada fila del registro. */
export const IG_KIND_TEXT: Readonly<Record<IgMessageKind, string>> = {
  comment: "comentario",
  dm: "mensaje",
  echo: "eco",
  private_reply: "respuesta privada",
  dm_reply: "respuesta",
  handoff: "te paso con…",
};
