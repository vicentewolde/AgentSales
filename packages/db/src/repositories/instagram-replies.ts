import {
  AppError,
  IG_DM_INTENTS,
  type IgConversation,
  type IgDmIntent,
  type IgKeywordTrigger,
  type IgMessage,
  type IgMessageStatus,
  type IgOutboundCount,
  type InstagramReplyRepository,
  type SecretBox,
} from "@agentsales/core";
import { and, count, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { SchemaDatabase } from "../client.js";
import { isUniqueViolation, withDbErrors } from "../errors.js";
import {
  igConversations,
  igKeywordTriggers,
  igMessages,
  listings,
  platformAccounts,
} from "../schema.js";

const KEYWORD_UNIQUE = "ig_keyword_triggers_keyword_unique";
const LISTING_ACCOUNT_UNIQUE = "ig_keyword_triggers_listing_account_unique";
const INBOUND_UNIQUE = "ig_messages_account_direction_external_unique";
const REPLY_UNIQUE = "ig_messages_reply_to_unique";

/** El dato asociado del cifrado: ata el texto a su fila (un cifrado copiado a otra no se abre). */
const conversationAad = (id: string) => `ig_conversation:${id}`;
const messageAad = (id: string) => `ig_message:${id}`;

const isIntent = (value: string | null): value is IgDmIntent =>
  value !== null && (IG_DM_INTENTS as readonly string[]).includes(value);

function toTrigger(row: typeof igKeywordTriggers.$inferSelect): IgKeywordTrigger {
  return {
    id: row.id,
    brokerId: row.brokerId,
    accountId: row.accountId,
    listingId: row.listingId,
    keyword: row.keyword,
    mediaExternalId: row.mediaExternalId,
    replyText: row.replyText,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * `InstagramReplyRepository` sobre Drizzle (F13-T09): el IGSID, el usuario y el texto entrante se
 * guardan cifrados con `box` (el IGSID, además, como HMAC para buscarlo).
 */
export function createInstagramReplyRepository(
  db: SchemaDatabase,
  box: SecretBox,
): InstagramReplyRepository {
  const toConversation = (row: typeof igConversations.$inferSelect): IgConversation => ({
    id: row.id,
    brokerId: row.brokerId,
    accountId: row.accountId,
    igsidHash: row.igsidHash,
    igsid: box.decrypt(row.igsidEncrypted, conversationAad(row.id)),
    username:
      row.usernameEncrypted === null
        ? null
        : box.decrypt(row.usernameEncrypted, conversationAad(row.id)),
    leadId: row.leadId,
    listingId: row.listingId,
    state: row.state,
    humanSince: row.humanSince,
    lastInboundAt: row.lastInboundAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  const toMessage = (row: typeof igMessages.$inferSelect): IgMessage => ({
    id: row.id,
    brokerId: row.brokerId,
    accountId: row.accountId,
    conversationId: row.conversationId,
    replyToId: row.replyToId,
    direction: row.direction,
    kind: row.kind,
    origin: row.origin,
    externalId: row.externalId,
    mediaExternalId: row.mediaExternalId,
    triggerId: row.triggerId,
    listingId: row.listingId,
    intent: isIntent(row.intent) ? row.intent : null,
    textIn:
      row.textInEncrypted === null ? null : box.decrypt(row.textInEncrypted, messageAad(row.id)),
    textOut: row.textOut,
    mode: row.mode,
    status: row.status,
    skipReason: row.skipReason,
    errorCode: row.errorCode,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  const countWhere = (f: IgOutboundCount) =>
    and(
      eq(igMessages.direction, "out"),
      f.accountId === undefined ? undefined : eq(igMessages.accountId, f.accountId),
      f.conversationId === undefined ? undefined : eq(igMessages.conversationId, f.conversationId),
      f.triggerId === undefined ? undefined : eq(igMessages.triggerId, f.triggerId),
      f.kinds === undefined ? undefined : inArray(igMessages.kind, [...f.kinds]),
      inArray(igMessages.status, [...f.statuses]),
      f.mode === undefined ? undefined : eq(igMessages.mode, f.mode),
      f.since === undefined ? undefined : gte(igMessages.createdAt, f.since),
      f.until === undefined ? undefined : lt(igMessages.createdAt, f.until),
    );

  const tally = (rows: Array<{ status: IgMessageStatus; n: number }>) => {
    const out: Partial<Record<IgMessageStatus, number>> = {};
    for (const row of rows) out[row.status] = Number(row.n);
    return out;
  };

  return {
    accountIdByInstagramUser(externalAccountId) {
      return withDbErrors(async () => {
        const [row] = await db
          .select({ id: platformAccounts.id })
          .from(platformAccounts)
          .where(
            and(
              eq(platformAccounts.platform, "instagram"),
              eq(platformAccounts.externalAccountId, externalAccountId),
            ),
          )
          .limit(1);
        return row?.id ?? null;
      });
    },

    listingIdsWithPage(brokerId) {
      return withDbErrors(async () => {
        const rows = await db
          .select({ id: listings.id })
          .from(listings)
          .where(and(eq(listings.brokerId, brokerId), eq(listings.pageEnabled, true)));
        return rows.map(({ id }) => id);
      });
    },

    listTriggersByListing(listingId) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(igKeywordTriggers)
          .where(eq(igKeywordTriggers.listingId, listingId))
          .orderBy(igKeywordTriggers.createdAt);
        return rows.map(toTrigger);
      });
    },

    listTriggersByAccount(accountId) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(igKeywordTriggers)
          .where(eq(igKeywordTriggers.accountId, accountId))
          .orderBy(igKeywordTriggers.createdAt);
        return rows.map(toTrigger);
      });
    },

    getTrigger(id) {
      return withDbErrors(async () => {
        const [row] = await db.select().from(igKeywordTriggers).where(eq(igKeywordTriggers.id, id));
        return row === undefined ? null : toTrigger(row);
      });
    },

    async upsertTrigger(input) {
      try {
        return await withDbErrors(async () => {
          const [row] = await db
            .insert(igKeywordTriggers)
            .values(input)
            .onConflictDoUpdate({
              target: [igKeywordTriggers.listingId, igKeywordTriggers.accountId],
              set: {
                keyword: input.keyword,
                mediaExternalId: input.mediaExternalId,
                replyText: input.replyText,
                enabled: input.enabled,
                updatedAt: sql`now()`,
              },
            })
            .returning();
          if (row === undefined) throw new AppError("IG_KEYWORD_WRITE_FAILED");
          return toTrigger(row);
        });
      } catch (error) {
        if (isUniqueViolation(error, KEYWORD_UNIQUE)) {
          throw new AppError(
            "IG_KEYWORD_TAKEN",
            "Esa palabra ya la usa otra propiedad en esta cuenta (para el mismo post o para todos)",
          );
        }
        if (isUniqueViolation(error, LISTING_ACCOUNT_UNIQUE)) {
          throw new AppError("IG_KEYWORD_CONFLICT", "La palabra cambió mientras tanto: repite");
        }
        throw error;
      }
    },

    deleteTrigger(id) {
      return withDbErrors(async () => {
        const deleted = await db
          .delete(igKeywordTriggers)
          .where(eq(igKeywordTriggers.id, id))
          .returning({ id: igKeywordTriggers.id });
        return deleted.length > 0;
      });
    },

    getAccountSettings(accountId) {
      return withDbErrors(async () => {
        const [row] = await db
          .select({
            accountId: platformAccounts.id,
            repliesEnabled: platformAccounts.repliesEnabled,
            dailyCap: platformAccounts.repliesDailyCap,
            leadsEnabled: platformAccounts.repliesLeadsEnabled,
            signature: platformAccounts.repliesSignature,
          })
          .from(platformAccounts)
          .where(eq(platformAccounts.id, accountId));
        return row ?? null;
      });
    },

    setAccountSettings(accountId, settings) {
      return withDbErrors(async () => {
        const [row] = await db
          .update(platformAccounts)
          .set({
            repliesEnabled: settings.repliesEnabled,
            repliesDailyCap: settings.dailyCap,
            repliesLeadsEnabled: settings.leadsEnabled,
            repliesSignature: settings.signature,
          })
          .where(eq(platformAccounts.id, accountId))
          .returning({
            accountId: platformAccounts.id,
            repliesEnabled: platformAccounts.repliesEnabled,
            dailyCap: platformAccounts.repliesDailyCap,
            leadsEnabled: platformAccounts.repliesLeadsEnabled,
            signature: platformAccounts.repliesSignature,
          });
        return row ?? null;
      });
    },

    listRepliesEnabledAccountIds() {
      return withDbErrors(async () => {
        const rows = await db
          .select({ id: platformAccounts.id })
          .from(platformAccounts)
          .where(
            and(
              eq(platformAccounts.platform, "instagram"),
              eq(platformAccounts.repliesEnabled, true),
              eq(platformAccounts.status, "connected"),
            ),
          );
        return rows.map(({ id }) => id);
      });
    },

    upsertConversation(input) {
      return withDbErrors(async () => {
        const id = crypto.randomUUID();
        // El id nuevo solo se usa si la fila no existía; si existía, se conserva el suyo (y su
        // cifrado, atado a su id). El usuario y la última entrada se actualizan después.
        await db
          .insert(igConversations)
          .values({
            id,
            brokerId: input.brokerId,
            accountId: input.accountId,
            igsidHash: input.igsidHash,
            igsidEncrypted: box.encrypt(input.igsid, conversationAad(id)),
            usernameEncrypted:
              input.username === null ? null : box.encrypt(input.username, conversationAad(id)),
            lastInboundAt: input.inboundAt,
          })
          .onConflictDoNothing({ target: [igConversations.accountId, igConversations.igsidHash] });
        const [row] = await db
          .select()
          .from(igConversations)
          .where(
            and(
              eq(igConversations.accountId, input.accountId),
              eq(igConversations.igsidHash, input.igsidHash),
            ),
          );
        if (row === undefined) throw new AppError("IG_CONVERSATION_WRITE_FAILED");
        if (row.id === id) return toConversation(row);
        const set: Partial<typeof igConversations.$inferInsert> = {};
        if (input.username !== null) {
          set.usernameEncrypted = box.encrypt(input.username, conversationAad(row.id));
        }
        if (
          input.inboundAt !== null &&
          (row.lastInboundAt === null || row.lastInboundAt < input.inboundAt)
        ) {
          set.lastInboundAt = input.inboundAt;
        }
        if (Object.keys(set).length === 0) return toConversation(row);
        const [updated] = await db
          .update(igConversations)
          .set(set)
          .where(eq(igConversations.id, row.id))
          .returning();
        return toConversation(updated ?? row);
      });
    },

    getConversation(id) {
      return withDbErrors(async () => {
        const [row] = await db.select().from(igConversations).where(eq(igConversations.id, id));
        return row === undefined ? null : toConversation(row);
      });
    },

    updateConversation(id, patch) {
      return withDbErrors(async () => {
        const [row] = await db
          .update(igConversations)
          .set(patch)
          .where(eq(igConversations.id, id))
          .returning();
        return row === undefined ? null : toConversation(row);
      });
    },

    listConversations(filters, limit) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(igConversations)
          .where(
            and(
              eq(igConversations.brokerId, filters.brokerId),
              filters.state === undefined ? undefined : eq(igConversations.state, filters.state),
            ),
          )
          .orderBy(desc(igConversations.updatedAt))
          .limit(limit);
        return rows.map(toConversation);
      });
    },

    async insertInbound(input) {
      const id = crypto.randomUUID();
      try {
        return await withDbErrors(async () => {
          const [row] = await db
            .insert(igMessages)
            .values({
              id,
              brokerId: input.brokerId,
              accountId: input.accountId,
              conversationId: input.conversationId,
              direction: "in",
              kind: input.kind,
              origin: input.origin,
              externalId: input.externalId,
              mediaExternalId: input.mediaExternalId,
              triggerId: input.triggerId,
              listingId: input.listingId,
              textInEncrypted:
                input.textIn === null ? null : box.encrypt(input.textIn, messageAad(id)),
              status: "received",
              occurredAt: input.occurredAt,
            })
            .returning();
          if (row === undefined) throw new AppError("IG_MESSAGE_WRITE_FAILED");
          return { message: toMessage(row), created: true };
        });
      } catch (error) {
        if (!isUniqueViolation(error, INBOUND_UNIQUE)) throw error;
        const [existing] = await withDbErrors(() =>
          db
            .select()
            .from(igMessages)
            .where(
              and(
                eq(igMessages.accountId, input.accountId),
                eq(igMessages.direction, "in"),
                eq(igMessages.externalId, input.externalId),
              ),
            ),
        );
        if (existing === undefined) throw error;
        return { message: toMessage(existing), created: false };
      }
    },

    async insertOutbound(input) {
      try {
        return await withDbErrors(async () => {
          const [row] = await db
            .insert(igMessages)
            .values({
              brokerId: input.brokerId,
              accountId: input.accountId,
              conversationId: input.conversationId,
              replyToId: input.replyToId,
              direction: "out",
              kind: input.kind,
              triggerId: input.triggerId,
              listingId: input.listingId,
              intent: input.intent,
              textOut: input.textOut,
              mode: input.mode,
              status: input.status,
              occurredAt: sql`now()`,
            })
            .returning();
          if (row === undefined) throw new AppError("IG_MESSAGE_WRITE_FAILED");
          return { message: toMessage(row), created: true };
        });
      } catch (error) {
        if (!isUniqueViolation(error, REPLY_UNIQUE)) throw error;
        const [existing] = await withDbErrors(() =>
          db.select().from(igMessages).where(eq(igMessages.replyToId, input.replyToId)),
        );
        if (existing === undefined) throw error;
        return { message: toMessage(existing), created: false };
      }
    },

    getMessage(id) {
      return withDbErrors(async () => {
        const [row] = await db.select().from(igMessages).where(eq(igMessages.id, id));
        return row === undefined ? null : toMessage(row);
      });
    },

    findOutboundByExternalId(accountId, externalId) {
      return withDbErrors(async () => {
        const [row] = await db
          .select()
          .from(igMessages)
          .where(
            and(
              eq(igMessages.accountId, accountId),
              eq(igMessages.direction, "out"),
              eq(igMessages.externalId, externalId),
            ),
          )
          .limit(1);
        return row === undefined ? null : toMessage(row);
      });
    },

    knownInboundIds(accountId, externalIds) {
      return withDbErrors(async () => {
        if (externalIds.length === 0) return [];
        const rows = await db
          .select({ externalId: igMessages.externalId })
          .from(igMessages)
          .where(
            and(
              eq(igMessages.accountId, accountId),
              eq(igMessages.direction, "in"),
              inArray(igMessages.externalId, [...externalIds]),
            ),
          );
        return rows.map(({ externalId }) => externalId).filter((id): id is string => id !== null);
      });
    },

    updateMessage(id, patch) {
      return withDbErrors(async () => {
        const [row] = await db
          .update(igMessages)
          .set(patch)
          .where(eq(igMessages.id, id))
          .returning();
        return row === undefined ? null : toMessage(row);
      });
    },

    setLlmUsage(id, usage) {
      return withDbErrors(async () => {
        await db.update(igMessages).set({ llmUsage: usage }).where(eq(igMessages.id, id));
      });
    },

    countOutbound(filters) {
      return withDbErrors(async () => {
        const [row] = await db.select({ n: count() }).from(igMessages).where(countWhere(filters));
        return Number(row?.n ?? 0);
      });
    },

    countPrivateReplies(filters) {
      return withDbErrors(async () => {
        const [row] = await db
          .select({ n: count() })
          .from(igMessages)
          .where(
            countWhere({
              triggerId: filters.triggerId,
              conversationId: filters.conversationId,
              kinds: ["private_reply"],
              statuses: filters.statuses,
              mode: filters.mode,
              since: filters.since,
            }),
          );
        return Number(row?.n ?? 0);
      });
    },

    listMessages(filters, limit) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(igMessages)
          .where(
            and(
              eq(igMessages.brokerId, filters.brokerId),
              filters.from === undefined ? undefined : gte(igMessages.createdAt, filters.from),
              filters.to === undefined ? undefined : lt(igMessages.createdAt, filters.to),
              filters.status === undefined ? undefined : eq(igMessages.status, filters.status),
              filters.conversationId === undefined
                ? undefined
                : eq(igMessages.conversationId, filters.conversationId),
            ),
          )
          .orderBy(desc(igMessages.createdAt))
          .limit(limit);
        return rows.map(toMessage);
      });
    },

    triggerCounts(triggerId) {
      return withDbErrors(async () => {
        const rows = await db
          .select({ direction: igMessages.direction, status: igMessages.status, n: count() })
          .from(igMessages)
          .where(eq(igMessages.triggerId, triggerId))
          .groupBy(igMessages.direction, igMessages.status);
        return {
          inbound: tally(rows.filter((r) => r.direction === "in")),
          outbound: tally(rows.filter((r) => r.direction === "out")),
        };
      });
    },

    listReceivedBefore(before, limit) {
      return withDbErrors(async () => {
        const rows = await db
          .select({ id: igMessages.id })
          .from(igMessages)
          .where(
            and(
              eq(igMessages.direction, "in"),
              eq(igMessages.status, "received"),
              lt(igMessages.createdAt, before),
            ),
          )
          .orderBy(igMessages.createdAt)
          .limit(limit);
        return rows.map(({ id }) => id);
      });
    },

    eraseInboundTextBefore(before) {
      return withDbErrors(async () => {
        const erased = await db
          .update(igMessages)
          .set({ textInEncrypted: null })
          .where(and(isNotNull(igMessages.textInEncrypted), lt(igMessages.createdAt, before)))
          .returning({ id: igMessages.id });
        return erased.length;
      });
    },
  };
}
