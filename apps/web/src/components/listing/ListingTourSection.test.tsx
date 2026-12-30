// @vitest-environment jsdom
import { gzipSync } from "node:zlib";
import { syntheticSpzBytes } from "@agentsales/core/testing";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../../test/harness.js";
import { checkSpzFile } from "../../api/tour-upload.js";

// F13-T20 (spec F13 §4.5): el recorrido 3D propio en el bloque «Página pública» del panel, con un
// SPZ inventado (los escaneos reales son del operador y no van al repositorio).

afterEach(cleanup);

const spzFile = (name = "exterior.spz", pointCount = 1500) =>
  new File([gzipSync(syntheticSpzBytes({ pointCount, extraBytes: 4000 }))], name);

async function setup() {
  const h = harness();
  const broker = await h.brokers.create(brokerData("marca"));
  const listing = await h.listings.create(newListing(broker.id, "P-001"));
  h.renderApp(`/propiedades/${listing.id}`);
  const region = await screen.findByRole("region", { name: /Recorrido 3D propio/ });
  return { ...h, listing, region };
}

const upload = async (region: HTMLElement, name: string, file: File) => {
  const form = within(region).getByRole("form", { name: "Subir una vista 3D" });
  fireEvent.change(within(form).getByLabelText(/^Nombre de la vista/), { target: { value: name } });
  fireEvent.change(within(form).getByLabelText(/^Escaneo/), { target: { files: [file] } });
  fireEvent.click(within(form).getByRole("button", { name: "Subir el escaneo" }));
};

describe("panel: recorrido 3D propio (F13-T20)", () => {
  it("revisa la cabecera del SPZ en el navegador antes de subir", async () => {
    expect(await checkSpzFile(spzFile())).toBeNull();
    expect(await checkSpzFile(new File(["hola"], "x.spz"))).toMatch(/no es un escaneo SPZ/);
    expect(await checkSpzFile(new File([gzipSync(new Uint8Array(100))], "x.spz"))).toMatch(
      /no es un escaneo SPZ/,
    );
  });

  it("sube un escaneo directo a R2, lo completa y lo lista", async () => {
    const { region, listing, requests, transfers, deps } = await setup();
    await upload(region, "Exterior", spzFile());
    expect(await within(region).findByText("Vista «Exterior» lista (1.500 puntos).")).toBeTruthy();
    const list = await within(region).findByRole("list", { name: "Vistas 3D" });
    expect(within(list).getByText("1. Exterior")).toBeTruthy();
    expect(within(list).getByText("Lista")).toBeTruthy();
    expect(transfers.map((transfer) => transfer.name)).toEqual([
      expect.stringMatching(/\/tour\/[0-9a-f]{64}\.spz$/),
    ]);
    expect(requests).toContain(`POST /listings/${listing.id}/tour/scenes`);
    expect((await deps.tourScenes.listByListing(listing.id))[0]?.pointCount).toBe(1500);
  });

  it("un archivo que no es SPZ se rechaza sin pedir la subida", async () => {
    const { region, listing, requests } = await setup();
    await upload(region, "Falso", new File(["no soy un escaneo"], "falso.spz"));
    expect(await within(region).findByText(/no es un escaneo SPZ/)).toBeTruthy();
    expect(requests).not.toContain(`POST /listings/${listing.id}/tour/scenes`);
  });

  it("renombra, da vuelta, ordena y quita con confirmación", async () => {
    const { region, listing, deps } = await setup();
    await upload(region, "Exterior", spzFile("a.spz", 10));
    await within(region).findByText("Vista «Exterior» lista (10 puntos).");
    await upload(region, "Living", spzFile("b.spz", 20));
    await within(region).findByText("Vista «Living» lista (20 puntos).");
    const list = within(region).getByRole("list", { name: "Vistas 3D" });
    await within(list).findByText("2. Living");

    fireEvent.click(within(list).getByRole("button", { name: "Subir Living en el orden" }));
    await within(list).findByText("1. Living");

    const first = within(list).getAllByRole("listitem")[0] as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "Dar vuelta" }));
    expect(await within(first).findByText(/dada vuelta/)).toBeTruthy();
    fireEvent.click(within(first).getByRole("button", { name: "Renombrar" }));
    fireEvent.change(within(first).getByLabelText("Nombre nuevo"), {
      target: { value: "Living y comedor" },
    });
    fireEvent.click(within(first).getByRole("button", { name: "Guardar" }));
    await within(list).findByText("1. Living y comedor");

    const second = within(list).getAllByRole("listitem")[1] as HTMLElement;
    fireEvent.click(within(second).getByRole("button", { name: "Quitar" }));
    fireEvent.click(within(second).getByRole("button", { name: "Sí, quitarla" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    const left = await deps.tourScenes.listByListing(listing.id);
    expect(left.map((scene) => [scene.name, scene.flip])).toEqual([["Living y comedor", true]]);
  });
});
