// @vitest-environment jsdom
import { setListingPage } from "@agentsales/core";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../test/harness.js";
import { displayWhatsapp, whatsappLink } from "../components/listing/listing-page-format.js";

// F13-T04 (spec F13 §2, ADR-0047): la página pública `/p/:slug`, sin sesión ni marco del panel.

afterEach(cleanup);

const ADMIN = { role: "admin" as const, brokerId: null };

async function setup({
  photos = 3,
  whatsapp = "+56 9 1111 2222" as string | null,
  extras = true,
}: {
  photos?: number;
  whatsapp?: string | null;
  extras?: boolean;
} = {}) {
  // Sin la sesión del administrador: la página la abre cualquiera.
  const h = harness({ session: "none" });
  const broker = await h.brokers.create({ ...brokerData("marca"), whatsapp });
  const listing = await h.listings.create(
    newListing(broker.id, "P-001", {
      propertyType: "Casa",
      operation: "rent",
      comuna: "Paine",
      priceAmount: 450000,
      priceCurrency: "CLP",
      unitNumber: "Casa 7",
      highlights: "Entorno natural y tranquilo",
      internalNotes: "Llaves con el vecino",
      attributes: { dormitorios: 3, banos: 1, sup_terreno_m2: 5000, orientacion: "Norte" },
    }),
  );
  await h.listings.promoteToReady(listing.id);
  for (let index = 0; index < photos; index++) {
    const original = await h.media.create({
      listingId: listing.id,
      brokerId: broker.id,
      kind: "image",
      storagePath: `orig/${index}.jpg`,
      mime: "image/jpeg",
      bytes: 10,
      checksum: String(index),
      sortOrder: index,
      isCover: index === 0,
    });
    await h.media.upsertDerivative({
      listingId: listing.id,
      brokerId: broker.id,
      kind: "image",
      role: "processed",
      variant: "pi_4x3",
      parentMediaId: original.id,
      storagePath: `pi/${index}.jpg`,
      mime: "image/jpeg",
      bytes: 5,
      checksum: `${index}-pi`,
      width: 1600,
      height: 1200,
      durationS: null,
    });
  }
  const aerial = await h.media.create({
    listingId: listing.id,
    brokerId: broker.id,
    kind: "video",
    storagePath: "orig/aereo.mp4",
    mime: "video/mp4",
    bytes: 10,
    checksum: "aereo",
    sortOrder: photos,
    isCover: false,
  });
  await setListingPage(h.deps, ADMIN, {
    listingId: listing.id,
    enabled: true,
    slug: "casa-huelquen",
    allowNoContact: true,
    ...(extras
      ? {
          tourUrl: "https://my.matterport.com/show/?m=abc",
          aerialMediaId: aerial.id,
          approxArea: { lat: -33.81, lng: -70.73 },
        }
      : {}),
  });
  return { ...h, listing };
}

describe("página pública /p/:slug (F13-T04)", () => {
  it("muestra la propiedad sin sesión: foto, título, precio, ficha, extras y WhatsApp", async () => {
    const { renderApp, requests } = await setup();
    renderApp("/p/casa-huelquen");

    expect(
      await screen.findByRole("heading", { level: 1, name: "Casa en arriendo en Paine" }),
    ).toBeTruthy();
    expect(screen.getByText("Arriendo · Paine, Metropolitana")).toBeTruthy();
    expect(screen.getByText("$450.000/mes")).toBeTruthy();
    expect(screen.getByText("Entorno natural y tranquilo")).toBeTruthy();

    const specs = screen.getByRole("list", { name: "Ficha" });
    expect(
      within(specs)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["3Dormitorios", "1Baños", "5000 m²Superficie de terreno"]);
    expect(screen.getByText("Orientación")).toBeTruthy();

    // La portada arriba y las tres en la galería, con las variantes firmadas.
    const gallery = screen
      .getByRole("heading", { name: "Fotos" })
      .closest("section") as HTMLElement;
    expect(within(gallery).getAllByRole("button")).toHaveLength(3);

    const tour = screen.getByRole("link", { name: /Abrir el recorrido 3D/ });
    expect(tour.getAttribute("href")).toBe("https://my.matterport.com/show/?m=abc");
    expect(tour.getAttribute("target")).toBe("_blank");
    expect(tour.getAttribute("rel")).toContain("noopener");
    expect(screen.getByLabelText("Video aéreo de la propiedad y su entorno").tagName).toBe("VIDEO");

    expect(screen.getByText(/Ubicación aproximada: Paine, Metropolitana\./)).toBeTruthy();
    expect(screen.getByText(/radio de unos 500 m/)).toBeTruthy();

    const whatsapp = screen.getByRole("link", { name: "Escribir por WhatsApp" });
    expect(whatsapp.getAttribute("href")).toBe(
      `https://wa.me/56911112222?text=${encodeURIComponent("Hola, me interesa la propiedad «Casa en arriendo en Paine» (ref. casa-huelquen).")}`,
    );
    expect(screen.getByText("+56 9 1111 2222")).toBeTruthy();

    // Nada privado, nada del panel y ningún pedido con sesión.
    const text = document.body.textContent ?? "";
    for (const secret of ["Llaves con el vecino", "Casa 7", "Calle Inventada", "P-001"]) {
      expect(text).not.toContain(secret);
    }
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(requests).toEqual(["GET /public/listings/casa-huelquen"]);
    expect(document.title).toBe("Casa en arriendo en Paine");
  });

  it("el visor se maneja con el teclado y con anterior y siguiente, y devuelve el foco", async () => {
    const { renderApp } = await setup();
    renderApp("/p/casa-huelquen");

    const second = await screen.findByRole("button", { name: "Ver foto 2 de 3" });
    fireEvent.click(second);
    const dialog = screen.getByRole("dialog", { name: "Foto 2 de 3" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cerrar" }));

    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "Foto 3 de 3" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "Foto 1 de 3" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Anterior" }));
    expect(screen.getByRole("dialog", { name: "Foto 3 de 3" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Siguiente" }));
    expect(screen.getByRole("dialog", { name: "Foto 1 de 3" })).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // El foco vuelve a la miniatura de la foto que estaba viendo (la 1).
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ver foto 1 de 3" }));
    expect(document.documentElement.classList.contains("pp-locked")).toBe(false);
  });

  it("sin extras ni WhatsApp: sin recorrido, sin video y sin botón de contacto", async () => {
    const { renderApp } = await setup({ whatsapp: null, extras: false, photos: 0 });
    renderApp("/p/casa-huelquen");

    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /recorrido 3D/ })).toBeNull();
    expect(screen.queryByLabelText("Video aéreo de la propiedad y su entorno")).toBeNull();
    expect(screen.queryByRole("link", { name: "Escribir por WhatsApp" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Fotos" })).toBeNull();
    expect(screen.queryByText(/radio de unos/)).toBeNull();
  });

  it("una propiedad cerrada dice que ya no está disponible, sin datos", async () => {
    const { renderApp, listings, listing } = await setup();
    await listings.changeStatus(listing.id, "ready", "closed", { closeReason: "rented" });
    renderApp("/p/casa-huelquen");

    expect(
      await screen.findByRole("heading", { name: "Esta propiedad ya no está disponible" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("Paine");
    expect(screen.queryByRole("link", { name: "Escribir por WhatsApp" })).toBeNull();
  });

  it("una página apagada o que no existe dice que no existe (sin reintentar)", async () => {
    const { renderApp, requests } = await setup();
    renderApp("/p/no-existe");
    expect(await screen.findByRole("heading", { name: "Esta página no existe" })).toBeTruthy();
    expect(requests).toEqual(["GET /public/listings/no-existe"]);
  });

  it("si la API falla, ofrece volver a intentar", async () => {
    const h = harness({
      session: "none",
      intercept: () =>
        Response.json({ error: { code: "DB_UNAVAILABLE", message: "x" } }, { status: 503 }),
    });
    h.renderApp("/p/casa-huelquen");
    expect(
      await screen.findByRole("heading", { name: "No pudimos cargar la propiedad" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Volver a intentar" })).toBeTruthy();
  });

  it("el recorrido 3D propio: un botón que abre el visor recién al tocarlo (F13-T20)", async () => {
    const h = await setup({ extras: false });
    const scene = await h.deps.tourScenes.create({
      brokerId: h.listing.brokerId,
      listingId: h.listing.id,
      name: "Exterior",
      sortOrder: 0,
      storagePath: "tour/a.spz",
      bytes: 10,
      checksum: "a",
      startCamera: null,
      flip: false,
    });
    await h.deps.tourScenes.markReady(scene.id, 100);
    await h.deps.tourScenes.create({
      brokerId: h.listing.brokerId,
      listingId: h.listing.id,
      name: "Pendiente",
      sortOrder: 1,
      storagePath: "tour/b.spz",
      bytes: 10,
      checksum: "b",
      startCamera: null,
      flip: false,
    });
    h.renderApp("/p/casa-huelquen");
    const open = await screen.findByRole("button", { name: "Ver el recorrido 3D" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/Pendiente/)).toBeNull();
    fireEvent.click(open);
    // jsdom no tiene WebGL: el diálogo lo explica y no carga el visor.
    const dialog = screen.getByRole("dialog", { name: /Recorrido 3D/ });
    expect(within(dialog).getByRole("status").textContent).toMatch(/no puede mostrar/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("formato de la página pública", () => {
  it("el número de WhatsApp legible y el enlace con el texto codificado", () => {
    expect(displayWhatsapp("56911112222")).toBe("+56 9 1111 2222");
    expect(displayWhatsapp("34600111222")).toBe("+34600111222");
    expect(whatsappLink({ number: "56911112222", text: "Hola, ¿sigue?" })).toBe(
      "https://wa.me/56911112222?text=Hola%2C%20%C2%BFsigue%3F",
    );
  });
});
