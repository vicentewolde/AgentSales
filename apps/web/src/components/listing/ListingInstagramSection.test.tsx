// @vitest-environment jsdom
import type { InMemoryInstagramReplyRepository } from "@agentsales/core/testing";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../../test/harness.js";

// F13-T13 (spec F13 §7.4.2): el bloque «Respuestas en Instagram» del detalle de una propiedad.

afterEach(() => cleanup());

async function setup({ account = true } = {}) {
  const h = harness();
  const broker = await h.brokers.create(brokerData("marca"));
  const listing = await h.listings.create(newListing(broker.id, "P-001"));
  if (account) {
    const connected = await h.deps.platformAccounts.upsertConnected({
      brokerId: broker.id,
      platform: "instagram",
      externalAccountId: "1784",
      displayName: "@marca",
      tokenExpiresAt: null,
      meta: {},
      credentials: { accessToken: "IGAA" },
    });
    (h.deps.igReplies as InMemoryInstagramReplyRepository).addAccount(connected.id, "1784");
  }
  return { ...h, listing };
}

const region = () => screen.findByRole("region", { name: /Respuestas en Instagram/ });

describe("panel: Respuestas en Instagram de una propiedad (F13-T13)", () => {
  it("sin cuenta de Instagram por la API, dice qué conectar", async () => {
    const { renderApp, listing } = await setup({ account: false });
    renderApp(`/propiedades/${listing.id}`);
    expect(await within(await region()).findByText(/conecta la cuenta de Instagram/)).toBeTruthy();
  });

  it("guarda la palabra apagada con su vista previa; encenderla pide confirmar y la página", async () => {
    const { renderApp, listing, requests } = await setup();
    renderApp(`/propiedades/${listing.id}`);
    const block = await region();
    fireEvent.change(await within(block).findByLabelText(/Palabra clave/), {
      target: { value: "Casa" },
    });
    fireEvent.click(within(block).getByRole("button", { name: "Guardar la palabra" }));
    expect(await within(block).findByText("Apagada")).toBeTruthy();
    expect(within(block).getByText(/Vista previa:/)).toBeTruthy();
    expect(requests).toContain(`PUT /listings/${listing.id}/instagram-keyword`);
    fireEvent.click(within(block).getByRole("button", { name: "Encender la palabra" }));
    fireEvent.click(within(block).getByRole("button", { name: "Sí, encender" }));
    expect(await within(block).findByText(/página pública encendida/)).toBeTruthy();
  });
});
