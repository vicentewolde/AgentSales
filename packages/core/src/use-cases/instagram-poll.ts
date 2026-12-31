import type { AbortSignalLike } from "../abort.js";
import { isAppError } from "../errors.js";
import {
  IG_COMMENT_MAX_AGE_MS,
  IG_INBOUND_TEXT_RETENTION_MS,
  IG_MESSAGING_WINDOW_MS,
  type InstagramInboundEvent,
} from "../instagram-replies.js";
import { accessTokenOf, isManualAccount } from "../platform-account.js";
import type { InstagramMessaging } from "../ports/instagram-messaging.js";
import {
  type HandleInstagramDeps,
  handleInstagramEvent,
  type IngestInstagramDeps,
  ingestInstagramEvents,
} from "./instagram-events.js";

// La consulta de respaldo (spec F13 §7.4.1, D8 y D25): mientras los webhooks no funcionen (sin App
// Review), el worker lee cada 2 minutos los comentarios de los posts con palabra activa y las
// conversaciones de las cuentas con respuestas encendidas, y los lleva al mismo caso de uso que el
// webhook. También retoma los eventos que quedaron sin procesar y borra el texto de 90 días.

export type PollInstagramDeps = HandleInstagramDeps &
  IngestInstagramDeps & {
    messaging: InstagramMessaging;
  };

export type PollInstagramResult = {
  accounts: number;
  created: number;
  handled: number;
  erased: number;
  /** Por cuenta, el código del error que cortó su consulta (sin datos). */
  failed: Array<{ accountId: string; code: string }>;
};

/** Cuántos posts recientes se miran para las palabras de «todos los posts». */
const RECENT_MEDIA = 10;
/** Un evento `received` de hace más de esto se retoma (el webhook no pudo encolarlo). */
const STALE_RECEIVED_MS = 2 * 60 * 1000;
/** Cuántos se retoman por vuelta. */
const STALE_BATCH = 50;

const codeOf = (error: unknown) => (isAppError(error) ? error.code : "INTERNAL_ERROR");

async function eventsOf(
  deps: PollInstagramDeps,
  accountId: string,
  externalAccountId: string,
  token: string,
  now: Date,
  signal: AbortSignalLike | undefined,
): Promise<InstagramInboundEvent[]> {
  const options = signal === undefined ? {} : { signal };
  const events: InstagramInboundEvent[] = [];
  const triggers = (await deps.igReplies.listTriggersByAccount(accountId)).filter((t) => t.enabled);
  if (triggers.length > 0) {
    const media = new Set(
      triggers.map((t) => t.mediaExternalId).filter((id): id is string => id !== null),
    );
    if (triggers.some((t) => t.mediaExternalId === null)) {
      const recent = await deps.messaging.recentMedia(token, externalAccountId, {
        ...options,
        limit: RECENT_MEDIA,
      });
      for (const item of recent) {
        if (
          item.createdAt === null ||
          now.getTime() - item.createdAt.getTime() <= IG_COMMENT_MAX_AGE_MS
        ) {
          media.add(item.id);
        }
      }
    }
    for (const mediaId of media) {
      for (const comment of await deps.messaging.listComments(token, mediaId, options)) {
        if (comment.fromId === null) continue;
        if (now.getTime() - comment.createdAt.getTime() > IG_COMMENT_MAX_AGE_MS) continue;
        events.push({
          kind: "comment",
          accountExternalId: externalAccountId,
          commentId: comment.id,
          fromId: comment.fromId,
          fromUsername: comment.fromUsername,
          text: comment.text,
          mediaId,
          occurredAt: comment.createdAt,
        });
      }
    }
  }
  const windowStart = now.getTime() - IG_MESSAGING_WINDOW_MS;
  for (const conversation of await deps.messaging.listConversations(token, options)) {
    if (conversation.updatedAt !== null && conversation.updatedAt.getTime() < windowStart) continue;
    const refs = (
      await deps.messaging.conversationMessages(token, conversation.id, options)
    ).filter((ref) => ref.createdAt === null || ref.createdAt.getTime() >= windowStart);
    const known = new Set(
      await deps.igReplies.knownInboundIds(
        accountId,
        refs.map((ref) => ref.id),
      ),
    );
    for (const ref of refs) {
      if (known.has(ref.id)) continue;
      const message = await deps.messaging.message(token, ref.id, options);
      const isEcho = message.fromId === externalAccountId;
      const personId = isEcho ? message.toId : message.fromId;
      if (personId === null) continue;
      events.push({
        kind: "dm",
        accountExternalId: externalAccountId,
        mid: message.id,
        personId,
        text: message.text,
        isEcho,
        occurredAt: message.createdAt,
      });
    }
  }
  return events;
}

/**
 * Una vuelta de la consulta (`ig.poll`): por cada cuenta con respuestas encendidas, lee lo nuevo,
 * lo guarda (idempotente: lo que ya llegó por webhook no se repite) y lo procesa. Un error de una
 * cuenta (token vencido, Meta no responde) no corta las demás. Después retoma lo que quedó
 * `received` y borra el texto entrante de más de 90 días.
 */
export async function pollInstagramReplies(
  deps: PollInstagramDeps,
  options: { signal?: AbortSignalLike } = {},
): Promise<PollInstagramResult> {
  const now = (deps.now ?? (() => new Date()))();
  const result: PollInstagramResult = {
    accounts: 0,
    created: 0,
    handled: 0,
    erased: 0,
    failed: [],
  };
  for (const accountId of await deps.igReplies.listRepliesEnabledAccountIds()) {
    const account = await deps.platformAccounts.get(accountId);
    if (account === null || account.platform !== "instagram" || isManualAccount(account)) continue;
    result.accounts += 1;
    try {
      const token = accessTokenOf(await deps.platformAccounts.getCredentials(account.id));
      const events = await eventsOf(
        deps,
        account.id,
        account.externalAccountId,
        token,
        now,
        options.signal,
      );
      const { created } = await ingestInstagramEvents(deps, events, "poll");
      result.created += created.length;
      for (const messageId of created) {
        await handleInstagramEvent(deps, messageId, options);
        result.handled += 1;
      }
    } catch (error) {
      if (isAppError(error) && error.code === "IG_ABORTED") throw error;
      result.failed.push({ accountId: account.id, code: codeOf(error) });
    }
  }
  const stale = await deps.igReplies.listReceivedBefore(
    new Date(now.getTime() - STALE_RECEIVED_MS),
    STALE_BATCH,
  );
  for (const messageId of stale) {
    await handleInstagramEvent(deps, messageId, options);
    result.handled += 1;
  }
  result.erased = await deps.igReplies.eraseInboundTextBefore(
    new Date(now.getTime() - IG_INBOUND_TEXT_RETENTION_MS),
  );
  return result;
}
