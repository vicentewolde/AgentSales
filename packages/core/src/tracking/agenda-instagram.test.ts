import { describe, expect, it } from "vitest";
import { agendaItems } from "./agenda.js";

// F13 etapa 2 (D31): «Mensajes para ti» en la agenda.

describe("agenda · Mensajes para ti", () => {
  it("una conversación para el corredor y un tope alcanzado entran después de «Te toca»", () => {
    const now = new Date("2027-01-05T15:00:00Z");
    const items = agendaItems({
      listings: [],
      publications: [],
      autoPublishBrokerIds: new Set(),
      pendingReviews: [],
      instagram: {
        conversations: [
          {
            id: "conv-1",
            accountId: "acc-1",
            brokerSlug: "vw",
            username: "persona",
            humanSince: now,
          },
        ],
        capped: [{ accountId: "acc-1", displayName: "@vw", brokerSlug: "vw", skipped: 2, at: now }],
      },
      now,
    });
    expect(items.map((i) => [i.kind, i.action, i.title])).toEqual([
      ["instagram_messages", "reply_instagram", "@persona"],
      ["instagram_messages", "instagram_cap", "@vw"],
    ]);
    expect(items[0]?.conversationId).toBe("conv-1");
  });
});
