import { AppError } from "../errors.js";
import {
  IG_DEFAULT_DAILY_CAP,
  type IgAccountSettings,
  type IgConversation,
  type IgKeywordTrigger,
  type IgMessage,
  type IgMessageStatus,
} from "../instagram-replies.js";
import type { LlmUsage } from "../llm-usage.js";
import type {
  IgOutboundCount,
  InstagramReplyRepository,
} from "../ports/instagram-reply-repository.js";

export type InMemoryInstagramReplyRepository = InstagramReplyRepository & {
  /** Da de alta una cuenta (su id de Meta y sus ajustes, por defecto apagada). */
  addAccount(
    accountId: string,
    externalAccountId: string,
    settings?: Partial<IgAccountSettings>,
  ): void;
  /** Las propiedades con la página encendida de cada corredor (D13). */
  setListingsWithPage(brokerId: string, listingIds: string[]): void;
  /** Todo lo guardado (para revisar en las pruebas). */
  messages: Map<string, IgMessage>;
  conversations: Map<string, IgConversation>;
  llmUsage: Map<string, LlmUsage>;
};

const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

/** El repositorio de respuestas en memoria, con la misma idempotencia que el de Postgres. */
export function createInMemoryInstagramReplyRepository(
  options: { now?: () => Date } = {},
): InMemoryInstagramReplyRepository {
  const clock = options.now ?? (() => new Date());
  let n = 0;
  const triggers = new Map<string, IgKeywordTrigger>();
  const settings = new Map<string, IgAccountSettings>();
  const externalIds = new Map<string, string>();
  const pages = new Map<string, string[]>();
  const conversations = new Map<string, IgConversation>();
  const messages = new Map<string, IgMessage>();
  const llmUsage = new Map<string, LlmUsage>();

  const matchesCount = (m: IgMessage, f: IgOutboundCount) =>
    m.direction === "out" &&
    (f.accountId === undefined || m.accountId === f.accountId) &&
    (f.conversationId === undefined || m.conversationId === f.conversationId) &&
    (f.triggerId === undefined || m.triggerId === f.triggerId) &&
    (f.kinds === undefined || f.kinds.includes(m.kind)) &&
    f.statuses.includes(m.status) &&
    (f.mode === undefined || m.mode === f.mode) &&
    (f.since === undefined || m.createdAt.getTime() >= f.since.getTime()) &&
    (f.until === undefined || m.createdAt.getTime() < f.until.getTime());

  const tally = (rows: IgMessage[]) => {
    const out: Partial<Record<IgMessageStatus, number>> = {};
    for (const row of rows) out[row.status] = (out[row.status] ?? 0) + 1;
    return out;
  };

  return {
    messages,
    conversations,
    llmUsage,
    addAccount(accountId, externalAccountId, overrides = {}) {
      externalIds.set(externalAccountId, accountId);
      settings.set(accountId, {
        accountId,
        repliesEnabled: false,
        dailyCap: IG_DEFAULT_DAILY_CAP,
        leadsEnabled: false,
        signature: null,
        ...overrides,
      });
    },
    setListingsWithPage(brokerId, listingIds) {
      pages.set(brokerId, listingIds);
    },
    async accountIdByInstagramUser(externalAccountId) {
      return externalIds.get(externalAccountId) ?? null;
    },
    async listingIdsWithPage(brokerId) {
      return pages.get(brokerId) ?? [];
    },
    async listTriggersByListing(listingId) {
      return [...triggers.values()].filter((t) => t.listingId === listingId);
    },
    async listTriggersByAccount(accountId) {
      return [...triggers.values()].filter((t) => t.accountId === accountId);
    },
    async getTrigger(id) {
      return triggers.get(id) ?? null;
    },
    async upsertTrigger(input) {
      const clash = [...triggers.values()].find(
        (t) =>
          t.accountId === input.accountId &&
          t.keyword === input.keyword &&
          (t.mediaExternalId ?? "") === (input.mediaExternalId ?? "") &&
          t.listingId !== input.listingId,
      );
      if (clash) throw new AppError("IG_KEYWORD_TAKEN", "La palabra ya se usa en esta cuenta");
      const current = [...triggers.values()].find(
        (t) => t.listingId === input.listingId && t.accountId === input.accountId,
      );
      const now = clock();
      const trigger: IgKeywordTrigger = {
        ...input,
        id: current?.id ?? uuid(++n),
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      };
      triggers.set(trigger.id, trigger);
      return trigger;
    },
    async deleteTrigger(id) {
      return triggers.delete(id);
    },
    async getAccountSettings(accountId) {
      return settings.get(accountId) ?? null;
    },
    async setAccountSettings(accountId, next) {
      if (!settings.has(accountId)) return null;
      const saved = { accountId, ...next };
      settings.set(accountId, saved);
      return saved;
    },
    async listRepliesEnabledAccountIds() {
      return [...settings.values()].filter((s) => s.repliesEnabled).map((s) => s.accountId);
    },
    async upsertConversation(input) {
      const existing = [...conversations.values()].find(
        (c) => c.accountId === input.accountId && c.igsidHash === input.igsidHash,
      );
      const now = clock();
      const later = (a: Date | null, b: Date | null) =>
        a === null ? b : b === null ? a : a > b ? a : b;
      const conversation: IgConversation = existing
        ? {
            ...existing,
            username: input.username ?? existing.username,
            lastInboundAt: later(existing.lastInboundAt, input.inboundAt),
            updatedAt: now,
          }
        : {
            id: uuid(++n),
            brokerId: input.brokerId,
            accountId: input.accountId,
            igsidHash: input.igsidHash,
            igsid: input.igsid,
            username: input.username,
            leadId: null,
            listingId: null,
            state: "auto",
            humanSince: null,
            lastInboundAt: input.inboundAt,
            createdAt: now,
            updatedAt: now,
          };
      conversations.set(conversation.id, conversation);
      return conversation;
    },
    async getConversation(id) {
      return conversations.get(id) ?? null;
    },
    async updateConversation(id, patch) {
      const current = conversations.get(id);
      if (!current) return null;
      const next = { ...current, ...patch, updatedAt: clock() };
      conversations.set(id, next);
      return next;
    },
    async listConversations(filters, limit) {
      return [...conversations.values()]
        .filter(
          (c) =>
            c.brokerId === filters.brokerId &&
            (filters.state === undefined || c.state === filters.state),
        )
        .slice(0, limit);
    },
    async insertInbound(input) {
      const dup = [...messages.values()].find(
        (m) =>
          m.direction === "in" &&
          m.accountId === input.accountId &&
          m.externalId === input.externalId,
      );
      if (dup) return { message: dup, created: false };
      const now = clock();
      const message: IgMessage = {
        id: uuid(++n),
        brokerId: input.brokerId,
        accountId: input.accountId,
        conversationId: input.conversationId,
        replyToId: null,
        direction: "in",
        kind: input.kind,
        origin: input.origin,
        externalId: input.externalId,
        mediaExternalId: input.mediaExternalId,
        triggerId: input.triggerId,
        listingId: input.listingId,
        intent: null,
        textIn: input.textIn,
        textOut: null,
        mode: null,
        status: "received",
        skipReason: null,
        errorCode: null,
        occurredAt: input.occurredAt,
        createdAt: now,
        updatedAt: now,
      };
      messages.set(message.id, message);
      return { message, created: true };
    },
    async insertOutbound(input) {
      const dup = [...messages.values()].find((m) => m.replyToId === input.replyToId);
      if (dup) return { message: dup, created: false };
      const now = clock();
      const message: IgMessage = {
        id: uuid(++n),
        brokerId: input.brokerId,
        accountId: input.accountId,
        conversationId: input.conversationId,
        replyToId: input.replyToId,
        direction: "out",
        kind: input.kind,
        origin: null,
        externalId: null,
        mediaExternalId: null,
        triggerId: input.triggerId,
        listingId: input.listingId,
        intent: input.intent,
        textIn: null,
        textOut: input.textOut,
        mode: input.mode,
        status: input.status,
        skipReason: null,
        errorCode: null,
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      };
      messages.set(message.id, message);
      return { message, created: true };
    },
    async getMessage(id) {
      return messages.get(id) ?? null;
    },
    async findOutboundByExternalId(accountId, externalId) {
      return (
        [...messages.values()].find(
          (m) => m.direction === "out" && m.accountId === accountId && m.externalId === externalId,
        ) ?? null
      );
    },
    async knownInboundIds(accountId, ids) {
      const known = new Set(
        [...messages.values()]
          .filter((m) => m.direction === "in" && m.accountId === accountId)
          .map((m) => m.externalId),
      );
      return ids.filter((id) => known.has(id));
    },
    async updateMessage(id, patch) {
      const current = messages.get(id);
      if (!current) return null;
      const next = { ...current, ...patch, updatedAt: clock() };
      messages.set(id, next);
      return next;
    },
    async setLlmUsage(id, usage) {
      llmUsage.set(id, usage);
    },
    async countOutbound(filters) {
      return [...messages.values()].filter((m) => matchesCount(m, filters)).length;
    },
    async countPrivateReplies(filters) {
      return [...messages.values()].filter((m) =>
        matchesCount(m, {
          triggerId: filters.triggerId,
          conversationId: filters.conversationId,
          kinds: ["private_reply"],
          statuses: filters.statuses,
          mode: filters.mode,
          since: filters.since,
        }),
      ).length;
    },
    async listMessages(filters, limit) {
      return [...messages.values()]
        .filter(
          (m) =>
            m.brokerId === filters.brokerId &&
            (filters.from === undefined || m.createdAt >= filters.from) &&
            (filters.to === undefined || m.createdAt < filters.to) &&
            (filters.status === undefined || m.status === filters.status) &&
            (filters.conversationId === undefined || m.conversationId === filters.conversationId),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    },
    async triggerCounts(triggerId) {
      const rows = [...messages.values()].filter((m) => m.triggerId === triggerId);
      return {
        inbound: tally(rows.filter((m) => m.direction === "in")),
        outbound: tally(rows.filter((m) => m.direction === "out")),
      };
    },
    async listReceivedBefore(before, limit) {
      return [...messages.values()]
        .filter((m) => m.direction === "in" && m.status === "received" && m.createdAt < before)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((m) => m.id);
    },
    async eraseInboundTextBefore(before) {
      let count = 0;
      for (const [id, m] of messages) {
        if (m.textIn !== null && m.createdAt < before) {
          messages.set(id, { ...m, textIn: null });
          count += 1;
        }
      }
      return count;
    },
  };
}
