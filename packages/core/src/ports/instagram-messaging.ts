import type { AbortSignalLike } from "../abort.js";

type CallOptions = { signal?: AbortSignalLike };

/** Un comentario leído por consulta (`GET /<IG_MEDIA_ID>/comments`). */
export type InstagramPolledComment = {
  id: string;
  text: string;
  /** El IGSID de quien comentó; `null` si Meta no lo entrega (no se puede responder). */
  fromId: string | null;
  fromUsername: string | null;
  createdAt: Date;
};

/** Un mensaje de una conversación (`GET /<MESSAGE_ID>`). */
export type InstagramPolledMessage = {
  id: string;
  fromId: string;
  toId: string | null;
  text: string | null;
  createdAt: Date;
};

/**
 * La mensajería de Instagram (spec F13 §7.4.1, T10): lo implementa `createInstagramMessaging` de
 * `@agentsales/publishers` con Instagram Login. Los errores son `AppError` `IG_*`: nunca llevan el
 * token ni el texto. Ningún test llama a Meta: msw o fakes.
 */
export interface InstagramMessaging {
  /** Respuesta privada a un comentario (una sola por comentario, dentro de 7 días). */
  privateReply(
    accessToken: string,
    igUserId: string,
    commentId: string,
    text: string,
    options?: CallOptions,
  ): Promise<{ messageId: string | null; recipientId: string | null }>;
  /** Un mensaje a quien escribió (dentro de 24 h desde su último mensaje). */
  sendMessage(
    accessToken: string,
    igUserId: string,
    recipientId: string,
    text: string,
    options?: CallOptions,
  ): Promise<{ messageId: string | null }>;
  /** Los posts y reels recientes de la cuenta (id y fecha). */
  recentMedia(
    accessToken: string,
    igUserId: string,
    options?: CallOptions & { limit?: number },
  ): Promise<Array<{ id: string; createdAt: Date | null }>>;
  /** Los comentarios de un post o reel. */
  listComments(
    accessToken: string,
    mediaId: string,
    options?: CallOptions,
  ): Promise<InstagramPolledComment[]>;
  /** Las conversaciones de la cuenta (id y última actividad). */
  listConversations(
    accessToken: string,
    options?: CallOptions,
  ): Promise<Array<{ id: string; updatedAt: Date | null }>>;
  /** Los mensajes recientes de una conversación (hasta 20, solo id y fecha). */
  conversationMessages(
    accessToken: string,
    conversationId: string,
    options?: CallOptions,
  ): Promise<Array<{ id: string; createdAt: Date | null }>>;
  /** El detalle de un mensaje. */
  message(
    accessToken: string,
    messageId: string,
    options?: CallOptions,
  ): Promise<InstagramPolledMessage>;
  /** Suscribe la cuenta a los avisos del webhook (`comments`, `messages`). */
  subscribeAccount(
    accessToken: string,
    igUserId: string,
    fields: readonly string[],
    options?: CallOptions,
  ): Promise<void>;
}
