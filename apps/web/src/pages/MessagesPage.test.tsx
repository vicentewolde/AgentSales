// @vitest-environment jsdom
import type { InMemoryInstagramReplyRepository } from "@agentsales/core/testing";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness } from "../../test/harness.js";

// F13-T13: «Mensajes de Instagram»: lo que pasó al corredor y el registro del día.

afterEach(() => cleanup());

async function setup() {
  const h = harness();
  const mine = await h.brokers.create(brokerData("mio"));
  const account = await h.deps.platformAccounts.upsertConnected({
    brokerId: mine.id,
    platform: "instagram",
    externalAccountId: "1784",
    displayName: "@mio",
    tokenExpiresAt: null,
    meta: {},
    credentials: { accessToken: "IGAA" },
  });
  const igReplies = h.deps.igReplies as InMemoryInstagramReplyRepository;
  igReplies.addAccount(account.id, "1784");
  const conversation = await igReplies.upsertConversation({
    brokerId: mine.id,
    accountId: account.id,
    igsidHash: "h1",
    igsid: "igsid-1",
    username: "persona.uno",
    inboundAt: new Date(),
  });
  await igReplies.updateConversation(conversation.id, { state: "human", humanSince: new Date() });
  await igReplies.insertInbound({
    brokerId: mine.id,
    accountId: account.id,
    conversationId: conversation.id,
    kind: "dm",
    origin: "poll",
    externalId: "mid-1",
    mediaExternalId: null,
    triggerId: null,
    listingId: null,
    textIn: "¿Puedo visitarla el sábado?",
    occurredAt: new Date(),
  });
  h.signInAsBroker(mine.id);
  return { h, igReplies, conversation };
}

describe("Mensajes de Instagram", () => {
  it("muestra la conversación para ti; el texto solo al abrirla; volver a automático", async () => {
    const { h, igReplies, conversation } = await setup();
    h.renderApp("/mensajes");
    expect(await screen.findByText("@persona.uno")).toBeTruthy();
    const log = await screen.findByRole("list", { name: "Registro" });
    expect(within(log).getByText("mensaje")).toBeTruthy();
    expect(screen.queryByText("¿Puedo visitarla el sábado?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver la conversación" }));
    expect(await screen.findByText("¿Puedo visitarla el sábado?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Volver a automático" }));
    await waitFor(async () =>
      expect((await igReplies.getConversation(conversation.id))?.state).toBe("auto"),
    );
  });
});
