import type { InstagramMessaging } from "@agentsales/core";
import { z } from "zod";
import {
  INSTAGRAM_GRAPH_ORIGIN,
  INSTAGRAM_GRAPH_VERSION,
  INSTAGRAM_REQUEST_TIMEOUT_MS,
} from "./constants.js";
import {
  type CallOptions,
  type InstagramGraphOptions,
  instagramRequest,
  parseList,
  parseSingle,
} from "./graph.js";

// La mensajería de Instagram con Instagram Login (spec F13 §7.4.1, T10; nota
// `docs/integraciones/instagram-mensajes.md`): la respuesta privada a un comentario, un mensaje a
// quien escribió, la lectura de comentarios y conversaciones para la consulta de respaldo (D8) y la
// suscripción de la cuenta a los avisos. El token va en la cabecera; ningún error lleva el texto.

const sendResponseSchema = z.object({
  recipient_id: z.string().optional(),
  message_id: z.string().optional(),
});

const dateOrNull = z
  .string()
  .optional()
  .transform((value) => {
    if (value === undefined) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  });

const commentSchema = z.object({
  id: z.string().min(1),
  text: z.string().default(""),
  timestamp: dateOrNull,
  username: z.string().optional(),
  from: z.object({ id: z.string().min(1), username: z.string().optional() }).optional(),
});

const mediaSchema = z.object({ id: z.string().min(1), timestamp: dateOrNull });
const conversationSchema = z.object({ id: z.string().min(1), updated_time: dateOrNull });
const messageRefSchema = z.object({ id: z.string().min(1), created_time: dateOrNull });
const messageSchema = z.object({
  id: z.string().min(1),
  created_time: dateOrNull,
  from: z.object({ id: z.string().min(1) }),
  to: z.object({ data: z.array(z.object({ id: z.string() })) }).optional(),
  message: z.string().optional(),
});

/** Comentarios por página de la consulta (los más recientes primero). */
const COMMENTS_LIMIT = 50;

export function createInstagramMessaging(options: InstagramGraphOptions = {}): InstagramMessaging {
  const base = `${options.origin ?? INSTAGRAM_GRAPH_ORIGIN}/${options.version ?? INSTAGRAM_GRAPH_VERSION}`;
  const timeoutMs = options.timeoutMs ?? INSTAGRAM_REQUEST_TIMEOUT_MS;
  const url = (path: string, query: Record<string, string> = {}) => {
    const result = new URL(`${base}/${path}`);
    for (const [name, value] of Object.entries(query)) result.searchParams.set(name, value);
    return result;
  };
  const get = (call: string, accessToken: string, target: URL, callOptions: CallOptions = {}) =>
    instagramRequest(call, target, { method: "GET", accessToken }, { ...callOptions, timeoutMs });
  const postJson = (
    call: string,
    accessToken: string,
    target: URL,
    json: unknown,
    callOptions: CallOptions = {},
  ) =>
    instagramRequest(
      call,
      target,
      { method: "POST", accessToken, json },
      { ...callOptions, timeoutMs },
    );

  return {
    async privateReply(accessToken, igUserId, commentId, text, callOptions) {
      const body = await postJson(
        "privateReply",
        accessToken,
        url(`${encodeURIComponent(igUserId)}/messages`),
        { recipient: { comment_id: commentId }, message: { text } },
        callOptions,
      );
      const sent = parseSingle("privateReply", sendResponseSchema, body);
      return { messageId: sent.message_id ?? null, recipientId: sent.recipient_id ?? null };
    },

    async sendMessage(accessToken, igUserId, recipientId, text, callOptions) {
      const body = await postJson(
        "sendMessage",
        accessToken,
        url(`${encodeURIComponent(igUserId)}/messages`),
        { recipient: { id: recipientId }, message: { text } },
        callOptions,
      );
      return { messageId: parseSingle("sendMessage", sendResponseSchema, body).message_id ?? null };
    },

    async recentMedia(accessToken, igUserId, { limit = 10, ...callOptions } = {}) {
      const body = await get(
        "recentMedia",
        accessToken,
        url(`${encodeURIComponent(igUserId)}/media`, {
          fields: "id,timestamp",
          limit: String(limit),
        }),
        callOptions,
      );
      return parseList("recentMedia", mediaSchema, body).map((m) => ({
        id: m.id,
        createdAt: m.timestamp,
      }));
    },

    async listComments(accessToken, mediaId, callOptions) {
      const body = await get(
        "listComments",
        accessToken,
        url(`${encodeURIComponent(mediaId)}/comments`, {
          fields: "id,text,timestamp,username,from",
          limit: String(COMMENTS_LIMIT),
        }),
        callOptions,
      );
      return parseList("listComments", commentSchema, body).map((c) => ({
        id: c.id,
        text: c.text,
        fromId: c.from?.id ?? null,
        fromUsername: c.from?.username ?? c.username ?? null,
        createdAt: c.timestamp ?? new Date(0),
      }));
    },

    async listConversations(accessToken, callOptions) {
      const body = await get(
        "listConversations",
        accessToken,
        url("me/conversations", { platform: "instagram", fields: "id,updated_time" }),
        callOptions,
      );
      return parseList("listConversations", conversationSchema, body).map((c) => ({
        id: c.id,
        updatedAt: c.updated_time,
      }));
    },

    async conversationMessages(accessToken, conversationId, callOptions) {
      const body = await get(
        "conversationMessages",
        accessToken,
        url(encodeURIComponent(conversationId), { fields: "messages{id,created_time}" }),
        callOptions,
      );
      const messages = (body as { messages?: unknown } | null)?.messages;
      return parseList("conversationMessages", messageRefSchema, messages).map((m) => ({
        id: m.id,
        createdAt: m.created_time,
      }));
    },

    async message(accessToken, messageId, callOptions) {
      const body = await get(
        "message",
        accessToken,
        url(encodeURIComponent(messageId), { fields: "id,created_time,from,to,message" }),
        callOptions,
      );
      const m = parseSingle("message", messageSchema, body);
      return {
        id: m.id,
        fromId: m.from.id,
        toId: m.to?.data[0]?.id ?? null,
        text: m.message ?? null,
        createdAt: m.created_time ?? new Date(0),
      };
    },

    async subscribeAccount(accessToken, igUserId, fields, callOptions) {
      await instagramRequest(
        "subscribeAccount",
        url(`${encodeURIComponent(igUserId)}/subscribed_apps`, {
          subscribed_fields: fields.join(","),
        }),
        { method: "POST", accessToken },
        { ...callOptions, timeoutMs },
      );
    },
  };
}
