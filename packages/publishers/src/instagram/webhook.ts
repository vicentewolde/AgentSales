import type { InstagramInboundEvent } from "@agentsales/core";
import { z } from "zod";

// Los avisos del webhook de Instagram (spec F13 §7.4.2, nota `instagram-mensajes.md` §4.5): un
// comentario (`comments`, plano o dentro de `changes[]`: qué forma llega con Instagram Login es NO
// VERIFICADO, se aceptan las dos) y los mensajes (`messaging[]`, con los ecos de la propia cuenta).
// Lo que no se entiende se descarta sin error: Meta reintenta 36 horas lo que no recibe 200.

const idish = z.union([z.string().min(1), z.number().transform(String)]);

const commentValueSchema = z.object({
  id: idish,
  text: z.string().default(""),
  from: z.object({ id: idish, username: z.string().optional() }),
  media: z.object({ id: idish }).optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
});

const messagingSchema = z.object({
  sender: z.object({ id: idish }),
  recipient: z.object({ id: idish }),
  timestamp: z.number().optional(),
  message: z
    .object({
      mid: z.string().min(1),
      text: z.string().optional(),
      is_echo: z.boolean().optional(),
      is_self: z.boolean().optional(),
      is_deleted: z.boolean().optional(),
    })
    .optional(),
});

const entrySchema = z.object({
  id: idish,
  time: z.number().optional(),
  field: z.string().optional(),
  value: z.unknown().optional(),
  changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional(),
  messaging: z.array(z.unknown()).optional(),
});

const payloadSchema = z.object({
  object: z.string(),
  entry: z.array(z.unknown()).max(1000),
});

/** Una hora de Meta: segundos o milisegundos desde 1970, o una fecha ISO. */
function dateOf(value: string | number | undefined, fallback: Date): Date {
  if (value === undefined) return fallback;
  if (typeof value === "number") return new Date(value < 1e12 ? value * 1000 : value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function commentEvent(
  accountExternalId: string,
  value: unknown,
  fallback: Date,
): InstagramInboundEvent | null {
  const parsed = commentValueSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    kind: "comment",
    accountExternalId,
    commentId: parsed.data.id,
    fromId: parsed.data.from.id,
    fromUsername: parsed.data.from.username ?? null,
    text: parsed.data.text,
    mediaId: parsed.data.media?.id ?? null,
    occurredAt: dateOf(parsed.data.timestamp, fallback),
  };
}

function messageEvent(
  accountExternalId: string,
  value: unknown,
  fallback: Date,
): InstagramInboundEvent | null {
  const parsed = messagingSchema.safeParse(value);
  const message = parsed.success ? parsed.data.message : undefined;
  if (!parsed.success || message === undefined || message.is_self || message.is_deleted) {
    return null;
  }
  const isEcho = message.is_echo === true;
  return {
    kind: "dm",
    accountExternalId,
    mid: message.mid,
    personId: isEcho ? parsed.data.recipient.id : parsed.data.sender.id,
    text: message.text ?? null,
    isEcho,
    occurredAt: dateOf(parsed.data.timestamp, fallback),
  };
}

/**
 * Los eventos de un aviso ya verificado (la firma la revisa la API antes de leerlo). Un cuerpo que
 * no es de Instagram o no se entiende da `[]`. `now` es la hora de respaldo si el aviso no la trae.
 */
export function parseInstagramWebhook(body: unknown, now: Date): InstagramInboundEvent[] {
  const payload = payloadSchema.safeParse(body);
  if (!payload.success || payload.data.object !== "instagram") return [];
  const events: InstagramInboundEvent[] = [];
  for (const raw of payload.data.entry) {
    const entry = entrySchema.safeParse(raw);
    if (!entry.success) continue;
    const account = entry.data.id;
    const at = dateOf(entry.data.time, now);
    if (entry.data.field === "comments") {
      const event = commentEvent(account, entry.data.value, at);
      if (event !== null) events.push(event);
    }
    for (const change of entry.data.changes ?? []) {
      if (change.field !== "comments") continue;
      const event = commentEvent(account, change.value, at);
      if (event !== null) events.push(event);
    }
    for (const item of entry.data.messaging ?? []) {
      const event = messageEvent(account, item, at);
      if (event !== null) events.push(event);
    }
  }
  return events;
}
