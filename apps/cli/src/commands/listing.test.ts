import { randomUUID } from "node:crypto";
import { type FieldDefinition, listingSubject } from "@agentsales/core";
import { createInMemoryFieldDefinitionRepository } from "@agentsales/core/testing";
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../test/harness.js";
import {
  parseApproxArea,
  register,
  runListing,
  runListingMusic,
  runListingPage,
} from "./listing.js";

/** Definición global sintética: solo importan la clave, la etiqueta y el orden. */
const definition = (key: string, label: string, sortOrder: number): FieldDefinition => ({
  id: randomUUID(),
  brokerId: null,
  category: "real_estate",
  key,
  label,
  type: "text",
  required: false,
  options: null,
  sourceColumn: key,
  isCore: false,
  minValue: null,
  maxValue: null,
  sortOrder,
  active: true,
});

async function setup() {
  const h = harness({
    deps: {
      fieldDefinitions: createInMemoryFieldDefinitionRepository([
        definition("dormitorios", "Dormitorios", 1),
        definition("amenities", "Amenities", 2),
      ]),
    },
  });
  const marca = await h.brokers.create(brokerData("marca"));
  const otra = await h.brokers.create(brokerData("otra-marca"));
  const listing = await h.listings.create(
    newListing(marca.id, "P-001", {
      unitNumber: "45",
      highlights: "Luminoso",
      internalNotes: "Llaves en conserjería",
      attributes: {
        dormitorios: 3,
        amenities: ["Piscina", "Quincho"],
        acepta_mascotas: true,
        _extra: { vista: "al cerro" },
      },
    }),
  );
  const photo = await h.media.create({
    listingId: listing.id,
    brokerId: marca.id,
    kind: "image",
    storagePath: `brokers/${marca.id}/listings/${listing.id}/original/a.jpg`,
    mime: "image/jpeg",
    bytes: 1_258_291,
    checksum: "a",
    sortOrder: 0,
    isCover: false,
  });
  await h.media.arrange(listingSubject(listing.id), [
    { id: photo.id, sortOrder: 0, isCover: true },
  ]);
  await h.listings.create(newListing(otra.id, "P-002"));
  return { h, listing, marca, otra };
}

describe("runListing", () => {
  it("busca por id_propiedad y muestra el detalle, sus atributos y medios", async () => {
    const { h, listing } = await setup();

    expect(await runListing({ ...h.io, client: h.client }, "P-001")).toBe(0);

    expect(h.text()).toBe(
      [
        "P-001 · Departamento en venta · Ñuñoa",
        "  Estado: Borrador (draft) · Corredor: marca",
        "  Precio: UF 5.800",
        "  Dirección: Calle Inventada 123, 45, Ñuñoa, Metropolitana (no se publica la dirección exacta)",
        "  Música del reel: Sin música",
        "  Destacados: Luminoso",
        "  Notas internas (no se publican): Llaves en conserjería",
        `  id: ${listing.id}`,
        "",
        "Atributos",
        "  Dormitorios: 3",
        "  Amenities: Piscina, Quincho",
        "  acepta_mascotas: Sí",
        "  vista (columna extra): al cerro",
        "",
        "Medios (1)",
        "  1. foto   image/jpeg  1,2 MB  portada",
      ].join("\n"),
    );
    expect(h.requests).toContain(`GET /listings/${listing.id}`);
  });

  it("un uuid va directo al detalle, aunque traiga espacios", async () => {
    const { h, listing } = await setup();

    expect(await runListing({ ...h.io, client: h.client }, ` ${listing.id} `)).toBe(0);
    expect(h.requests).toEqual(["GET /brokers", `GET /listings/${listing.id}`]);
  });

  it("si el id_propiedad está en dos corredores pide --broker, y con él lo encuentra", async () => {
    const { h, otra } = await setup();
    const repeated = await h.listings.create(newListing(otra.id, "P-001", { comuna: "Maipú" }));

    expect(await runListing({ ...h.io, client: h.client }, "P-001")).toBe(1);
    expect(h.errors()).toBe(
      "✗ LISTING_AMBIGUOUS: P-001 existe en 2 corredores (otra-marca, marca)\n  → Indica cuál con --broker <slug>",
    );

    // `--broker` se normaliza como slug.
    expect(await runListing({ ...h.io, client: h.client }, "P-001", { broker: "Otra Marca" })).toBe(
      0,
    );
    expect(h.text()).toContain(`id: ${repeated.id}`);
  });

  it.each([
    ["P-404", {}, "✗ LISTING_NOT_FOUND: No existe la propiedad P-404"],
    [
      "P-002",
      { broker: "marca" },
      "✗ LISTING_NOT_FOUND: No existe la propiedad P-002 en ese corredor",
    ],
    ["P-001", { broker: "nadie" }, "✗ BROKER_NOT_FOUND: No existe el corredor nadie"],
    [randomUUID(), {}, "✗ LISTING_NOT_FOUND"],
  ])("%s %j da un error claro", async (ref, options, message) => {
    const { h } = await setup();

    expect(await runListing({ ...h.io, client: h.client }, ref, options)).toBe(1);
    expect(h.errors()).toContain(message);
  });

  it("--json entrega el aviso y sus medios con las URLs", async () => {
    const { h, listing } = await setup();

    await runListing({ ...h.io, client: h.client }, "P-001", { json: true });

    const parsed = JSON.parse(h.out[0] ?? "");
    expect(parsed.listing.id).toBe(listing.id);
    expect(parsed.media[0]).toMatchObject({
      isCover: true,
      url: expect.stringContaining("?firma"),
    });
  });

  it("sin medios y con la dirección exacta publicable", async () => {
    const { h, otra } = await setup();
    await h.listings.create(
      newListing(otra.id, "P-003", { showExactAddress: true, operation: null, comuna: null }),
    );

    await runListing({ ...h.io, client: h.client }, "P-003");

    expect(h.text()).toContain("P-003 · Departamento\n");
    expect(h.text()).toContain("  Dirección: Calle Inventada 123, Metropolitana\n");
    expect(h.text()).toContain("Medios (0)\n  Sin fotos ni videos");
  });
});

describe("listing <acción> --broker por commander (ensayo de la demo de F9)", () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it("--broker llega a la acción, antes o después de su nombre", async () => {
    const { h, listing, otra } = await setup();
    await h.listings.create(newListing(otra.id, "P-001"));
    const program = new Command().exitOverride();
    register(program, {
      ...h.io,
      api: () => h.client,
      confirm: async () => false,
    } as unknown as Parameters<typeof register>[1]);

    await program.parseAsync(["listing", "ready", "P-001", "--broker", "marca"], { from: "user" });
    expect(h.errors()).not.toContain("LISTING_AMBIGUOUS");
    expect(process.exitCode).toBe(0);
    expect((await h.listings.get(listing.id))?.status).toBe("ready");

    await program.parseAsync(
      ["listing", "--broker", "marca", "close", "P-001", "--reason", "retirada", "--yes"],
      { from: "user" },
    );
    expect(h.errors()).not.toContain("LISTING_AMBIGUOUS");
    expect(process.exitCode).toBe(0);
    expect((await h.listings.get(listing.id))?.status).toBe("closed");
  });
});

describe("listing music (F9.5-T19)", () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it("elige una pista, la muestra en el detalle y sugiere preparar; ninguna la quita", async () => {
    const { h, listing } = await setup();
    const io = { ...h.io, client: h.client };

    expect(await runListingMusic(io, "P-001", "Serenade-Guitar")).toBe(0);
    expect(h.text()).toContain("✓ P-001: música del reel → Serenade Guitar · Elegante");
    expect(h.text()).toContain("agentsales prepare P-001 --no-texts");
    expect(h.requests).toContain(`PATCH /listings/${listing.id}`);
    expect((await h.listings.get(listing.id))?.musicTrackId).toBe("serenade-guitar");

    await runListing(io, "P-001");
    expect(h.text()).toContain("  Música del reel: Serenade Guitar · Elegante");

    expect(await runListingMusic(io, "P-001", "ninguna")).toBe(0);
    expect((await h.listings.get(listing.id))?.musicTrackId).toBeNull();
  });

  it("una pista que no existe se rechaza sin llamar a la API, con la lista de pistas", async () => {
    const { h, listing } = await setup();
    expect(await runListingMusic({ ...h.io, client: h.client }, "P-001", "rock")).not.toBe(0);
    expect(h.errors()).toContain("MUSIC_TRACK_INVALID");
    expect(h.errors()).toContain("calm-piano");
    expect(h.requests).not.toContain(`PATCH /listings/${listing.id}`);
  });

  it("por commander: listing music <propiedad> <pista> --broker", async () => {
    const { h, listing } = await setup();
    const program = new Command().exitOverride();
    register(program, {
      ...h.io,
      api: () => h.client,
    } as unknown as Parameters<typeof register>[1]);
    await program.parseAsync(["listing", "music", "P-001", "calm-piano", "--broker", "marca"], {
      from: "user",
    });
    expect(process.exitCode).toBe(0);
    expect((await h.listings.get(listing.id))?.musicTrackId).toBe("calm-piano");
  });
});

describe("listing page (F13-T05)", () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  const io = (h: Awaited<ReturnType<typeof setup>>["h"], answer = true) => {
    const asked: string[] = [];
    return {
      asked,
      deps: {
        ...h.io,
        client: h.client,
        confirm: async (question: string) => {
          asked.push(question);
          return answer;
        },
      },
    };
  };

  it("sin on|off ni cambios muestra el estado y el nombre sugerido, sin cambiar nada", async () => {
    const { h, listing } = await setup();
    const { deps } = io(h);
    expect(await runListingPage(deps, "P-001", undefined)).toBe(0);
    expect(h.text()).toBe(
      [
        "Página pública de P-001: apagada",
        "  Enlace: sin nombre todavía (al encenderla: /p/departamento-nunoa)",
        "  Recorrido 3D: —",
        "  Video aéreo: —",
        "  Zona aproximada: —",
        "  WhatsApp de contacto: falta (la página va sin botón de contacto)",
      ].join("\n"),
    );
    expect(h.requests).toContain(`GET /listings/${listing.id}/page`);
    expect(h.requests).not.toContain(`PUT /listings/${listing.id}/page`);
  });

  it("on pregunta antes; sin WhatsApp pide --allow-no-contact; luego muestra el enlace", async () => {
    const { h, listing } = await setup();
    const declined = io(h, false);
    expect(await runListingPage(declined.deps, "P-001", "on")).toBe(1);
    expect(declined.asked[0]).toContain("/p/departamento-nunoa");
    expect(h.requests).not.toContain(`PUT /listings/${listing.id}/page`);

    expect(await runListingPage({ ...io(h).deps }, "P-001", "on", { yes: true })).not.toBe(0);
    expect(h.errors()).toContain("LISTING_PAGE_NO_CONTACT");

    const accepted = io(h);
    expect(await runListingPage(accepted.deps, "P-001", "on", { allowNoContact: true })).toBe(0);
    expect(accepted.asked).toHaveLength(1);
    expect(h.text()).toContain("✓ Página pública de P-001 guardada");
    expect(h.text()).toContain("Página pública de P-001: encendida");
    expect(h.text()).toContain("  Enlace: http://127.0.0.1:5173/p/departamento-nunoa");

    // Ya encendida, cambiar un extra no vuelve a preguntar; off la apaga sin preguntar.
    const again = io(h);
    expect(await runListingPage(again.deps, "P-001", undefined, { slug: "depto-nunoa" })).toBe(0);
    expect(await runListingPage(again.deps, "P-001", "off")).toBe(0);
    expect(again.asked).toEqual([]);
    expect(await h.listingPages.get(listing.id)).toMatchObject({
      enabled: false,
      slug: "depto-nunoa",
    });
  });

  it("los extras se guardan sin encenderla y ninguno/ninguna los quita", async () => {
    const { h, listing } = await setup();
    const { deps, asked } = io(h);
    expect(
      await runListingPage(deps, "P-001", undefined, {
        tourUrl: "https://my.matterport.com/show/?m=abc",
        approxArea: "-33.45678, -70.61234, 800",
      }),
    ).toBe(0);
    expect(asked).toEqual([]);
    expect(h.text()).toContain("  Zona aproximada: -33.457, -70.612 (radio 800 m)");
    expect(await h.listingPages.get(listing.id)).toEqual({
      enabled: false,
      slug: null,
      tourUrl: "https://my.matterport.com/show/?m=abc",
      aerialMediaId: null,
      area: { lat: -33.457, lng: -70.612, radiusM: 800 },
    });
    expect(
      await runListingPage(deps, "P-001", undefined, {
        tourUrl: "ninguno",
        approxArea: "ninguna",
        aerial: "ninguno",
      }),
    ).toBe(0);
    expect(await h.listingPages.get(listing.id)).toMatchObject({
      tourUrl: null,
      area: null,
      aerialMediaId: null,
    });
  });

  it("un estado o una zona mal escritos se rechazan sin llamar a la API", async () => {
    const { h, listing } = await setup();
    const { deps } = io(h);
    expect(await runListingPage(deps, "P-001", "prender")).not.toBe(0);
    expect(h.errors()).toContain("LISTING_PAGE_STATE_INVALID");
    expect(await runListingPage(deps, "P-001", undefined, { approxArea: "-33.4" })).not.toBe(0);
    expect(h.errors()).toContain("APPROX_AREA_INVALID");
    expect(h.requests).not.toContain(`GET /listings/${listing.id}/page`);
  });

  it("por commander: listing page <propiedad> on --slug --allow-no-contact --yes", async () => {
    const { h, listing } = await setup();
    const program = new Command().exitOverride();
    register(program, {
      ...h.io,
      api: () => h.client,
      confirm: async () => false,
    } as unknown as Parameters<typeof register>[1]);
    await program.parseAsync(
      ["listing", "page", "P-001", "on", "--slug", "casa-nunoa", "--allow-no-contact", "--yes"],
      { from: "user" },
    );
    expect(process.exitCode).toBe(0);
    expect(await h.listingPages.get(listing.id)).toMatchObject({
      enabled: true,
      slug: "casa-nunoa",
    });
  });
});

describe("parseApproxArea", () => {
  it("latitud, longitud y radio opcional entero", () => {
    expect(parseApproxArea("-33.8,-70.7")).toEqual({ lat: -33.8, lng: -70.7 });
    expect(parseApproxArea(" -33.8 , -70.7 , 600 ")).toEqual({
      lat: -33.8,
      lng: -70.7,
      radiusM: 600,
    });
    for (const bad of ["", "-33.8", "a,b", "1,2,3,4", "1,2,3.5", "1,,2"]) {
      expect(() => parseApproxArea(bad), bad).toThrow();
    }
  });
});
