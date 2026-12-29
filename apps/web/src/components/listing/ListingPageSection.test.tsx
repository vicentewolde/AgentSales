// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { brokerData, harness, newListing } from "../../../test/harness.js";
import { parseLatLng } from "./listing-page-format.js";

// F13-T05 (spec F13 §4.2): el bloque «Página pública» del detalle de una propiedad.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function setup({ whatsapp = "+56 9 1111 2222" as string | null } = {}) {
  const h = harness();
  const broker = await h.brokers.create({ ...brokerData("marca"), whatsapp });
  const listing = await h.listings.create(newListing(broker.id, "P-001"));
  const video = await h.media.create({
    listingId: listing.id,
    brokerId: broker.id,
    kind: "video",
    storagePath: `brokers/${broker.id}/listings/${listing.id}/original/aereo.mp4`,
    mime: "video/mp4",
    bytes: 10,
    checksum: "aereo",
    sortOrder: 0,
    isCover: false,
  });
  return { ...h, listing, video };
}

const section = async () =>
  screen.findByRole("region", { name: /Página pública/ }).then(async (region) => {
    await within(region).findByText("Apagada");
    return region;
  });

const stubClipboard = (writeText: (text: string) => Promise<void>) =>
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

describe("panel: Página pública de una propiedad (F13-T05)", () => {
  it("nace apagada; encender pide confirmar en la página y luego muestra el enlace", async () => {
    const { renderApp, listing, requests, deps } = await setup();
    const copied: string[] = [];
    stubClipboard(async (text) => {
      copied.push(text);
    });
    renderApp(`/propiedades/${listing.id}`);
    const region = await section();
    expect(requests).toContain(`GET /listings/${listing.id}/page`);
    expect(within(region).getByPlaceholderText("departamento-nunoa")).toBeTruthy();

    // Cancelar no cambia nada.
    fireEvent.click(within(region).getByRole("button", { name: "Encender la página" }));
    expect(within(region).getByText(/visible para cualquiera que tenga el enlace/)).toBeTruthy();
    fireEvent.click(within(region).getByRole("button", { name: "Cancelar" }));
    expect(requests).not.toContain(`PUT /listings/${listing.id}/page`);

    fireEvent.click(within(region).getByRole("button", { name: "Encender la página" }));
    fireEvent.click(within(region).getByRole("button", { name: "Sí, encender la página" }));
    expect(await within(region).findByText("Encendida")).toBeTruthy();
    expect(within(region).getByText("http://127.0.0.1:5173/p/departamento-nunoa")).toBeTruthy();
    expect((await deps.listingPages.get(listing.id))?.enabled).toBe(true);
    const open = within(region).getByRole("link", { name: "Abrir la página" });
    expect(open.getAttribute("href")).toBe("http://127.0.0.1:5173/p/departamento-nunoa");
    expect(open.getAttribute("target")).toBe("_blank");

    fireEvent.click(within(region).getByRole("button", { name: "Copiar el enlace" }));
    expect(await within(region).findByText("Enlace copiado")).toBeTruthy();
    expect(copied).toEqual(["http://127.0.0.1:5173/p/departamento-nunoa"]);

    fireEvent.click(within(region).getByRole("button", { name: "Apagar la página" }));
    expect(await within(region).findByText("Apagada")).toBeTruthy();
    expect((await deps.listingPages.get(listing.id))?.enabled).toBe(false);
  });

  it("si el portapapeles no deja copiar, lo dice", async () => {
    const { renderApp, listing } = await setup();
    stubClipboard(async () => {
      throw new Error("sin permiso");
    });
    renderApp(`/propiedades/${listing.id}`);
    const region = await section();
    fireEvent.click(within(region).getByRole("button", { name: "Encender la página" }));
    fireEvent.click(within(region).getByRole("button", { name: "Sí, encender la página" }));
    fireEvent.click(await within(region).findByRole("button", { name: "Copiar el enlace" }));
    expect(await within(region).findByText("No se pudo copiar: selecciónalo a mano")).toBeTruthy();
  });

  it("sin WhatsApp de la marca, encender exige aceptar la página sin contacto", async () => {
    const { renderApp, listing, deps } = await setup({ whatsapp: null });
    renderApp(`/propiedades/${listing.id}`);
    const region = await section();
    fireEvent.click(within(region).getByRole("button", { name: "Encender la página" }));
    const confirm = within(region).getByRole("button", { name: "Sí, encender la página" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(region).getByRole("checkbox", { name: /sin botón de contacto/ }));
    fireEvent.click(confirm);
    expect(await within(region).findByText("Encendida")).toBeTruthy();
    expect((await deps.listingPages.get(listing.id))?.enabled).toBe(true);
  });

  it("guarda el nombre, el recorrido y la zona sin encenderla; lista los videos", async () => {
    const { renderApp, listing, video, deps, requests } = await setup();
    renderApp(`/propiedades/${listing.id}`);
    const region = await section();
    const form = within(region).getByRole("form", { name: "Datos de la página" });

    fireEvent.change(within(form).getByLabelText(/Nombre en el enlace/), {
      target: { value: "depto-nunoa" },
    });
    fireEvent.change(within(form).getByLabelText(/Recorrido 3D/), {
      target: { value: "https://my.matterport.com/show/?m=abc" },
    });
    // Los videos de la propiedad, para elegir el aéreo (los ids en memoria no son uuid: la
    // elección la prueban core y la API).
    const aerial = within(form).getByLabelText(/Video aéreo/);
    expect(within(aerial).getByRole("option", { name: "Video 1" }).getAttribute("value")).toBe(
      video.id,
    );
    // Una zona mal escrita se marca sin llamar a la API.
    fireEvent.change(within(form).getByLabelText(/Zona aproximada/), {
      target: { value: "-33.45" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Guardar los datos de la página" }));
    expect(await within(form).findByText(/separadas por coma/)).toBeTruthy();
    expect(requests).not.toContain(`PUT /listings/${listing.id}/page`);

    fireEvent.change(within(form).getByLabelText(/Zona aproximada/), {
      target: { value: "-33.45678, -70.61234" },
    });
    fireEvent.change(within(form).getByLabelText(/Radio/), { target: { value: "800" } });
    fireEvent.click(within(form).getByRole("button", { name: "Guardar los datos de la página" }));
    await waitFor(async () =>
      expect(await deps.listingPages.get(listing.id)).toEqual({
        enabled: false,
        slug: "depto-nunoa",
        tourUrl: "https://my.matterport.com/show/?m=abc",
        aerialMediaId: null,
        area: { lat: -33.457, lng: -70.612, radiusM: 800 },
      }),
    );
    // El formulario muestra lo guardado (con 3 decimales).
    expect(await within(region).findByDisplayValue("-33.457, -70.612")).toBeTruthy();
  });

  it("un recorrido que no es https se rechaza con el mensaje en simple", async () => {
    const { renderApp, listing } = await setup();
    renderApp(`/propiedades/${listing.id}`);
    const region = await section();
    const form = within(region).getByRole("form", { name: "Datos de la página" });
    fireEvent.change(within(form).getByLabelText(/Recorrido 3D/), {
      target: { value: "http://inseguro.cl/tour" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Guardar los datos de la página" }));
    expect(
      await within(region).findByText("El enlace del recorrido 3D tiene que empezar con https://."),
    ).toBeTruthy();
  });
});

describe("parseLatLng", () => {
  it("dos números separados por coma; lo demás es null", () => {
    expect(parseLatLng(" -33.812 , -70.735 ")).toEqual({ lat: -33.812, lng: -70.735 });
    expect(parseLatLng("-33.8")).toBeNull();
    expect(parseLatLng("a, b")).toBeNull();
    expect(parseLatLng("1, 2, 3")).toBeNull();
    expect(parseLatLng(", 2")).toBeNull();
  });
});
