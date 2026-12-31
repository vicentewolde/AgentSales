import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { syntheticSpzBytes } from "@agentsales/core/testing";
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import { brokerData, harness, newListing } from "../../test/harness.js";
import { register } from "./listing.js";
import { parseVector, runListingTour } from "./listing-tour.js";

// F13-T21 (spec F13 §4.5): `listing tour` contra la API en proceso, con un SPZ inventado.

const dirs: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const h = harness();
  const marca = await h.brokers.create(brokerData("marca"));
  const listing = await h.listings.create(newListing(marca.id, "P-001"));
  const cwd = await mkdtemp(join(tmpdir(), "tour-"));
  dirs.push(cwd);
  const spz = async (name: string, pointCount: number) => {
    await writeFile(
      join(cwd, name),
      gzipSync(syntheticSpzBytes({ pointCount, extraBytes: 3000 + pointCount })),
    );
    return name;
  };
  const asked: string[] = [];
  const deps = (answer = true) => ({
    ...h.io,
    client: h.client,
    cwd,
    sleep: async () => {},
    putFile: h.putFile,
    confirm: async (question: string) => {
      asked.push(question);
      return answer;
    },
  });
  const tour = (action: string | undefined, args: string[] = [], options = {}, answer = true) =>
    runListingTour(deps(answer), "P-001", action, args, options);
  const sceneIds = async () =>
    (await h.client.listings[":id"].tour.$get({ param: { id: listing.id } }).then((r) => r.json()))
      .scenes;
  return { h, listing, cwd, spz, tour, asked, sceneIds };
}

describe("listing tour (F13-T21)", () => {
  it("add revisa el SPZ, sube a R2, completa y muestra los puntos; list las muestra", async () => {
    const s = await setup();
    const file = await s.spz("exterior.spz", 432_620);
    expect(
      await s.tour("add", [file], {
        name: "Exterior",
        camera: "0,1.5,0",
        target: "-3.9,-0.3,-4.6",
        flip: true,
      }),
    ).toBe(0);
    expect(s.h.text()).toContain("Vista «Exterior» lista: 432.620 puntos");
    expect([...s.h.storage.objects.keys()].some((key) => key.endsWith(".spz"))).toBe(true);
    expect(s.h.requests).toContain(`POST /listings/${s.listing.id}/tour/scenes`);

    expect(await s.tour(undefined)).toBe(0);
    const text = s.h.text();
    expect(text).toContain("Recorrido 3D de P-001 (1 vista(s))");
    expect(text).toContain("1. Exterior  lista");
    expect(text).toContain("cámara 0, 1.5, 0 → -3.9, -0.3, -4.6 · dada vuelta");
    expect(text).not.toContain("r2.test");

    // El mismo archivo otra vez: nada que subir.
    expect(await s.tour("add", [file], { name: "Exterior" })).toBe(0);
    expect(s.h.text()).toContain("nada que subir");
  });

  it("add rechaza un archivo que no es SPZ sin llamar a la API, y --camera sin --target", async () => {
    const s = await setup();
    await writeFile(join(s.cwd, "foto.spz"), gzipSync(Buffer.from("no soy un escaneo".repeat(20))));
    expect(await s.tour("add", ["foto.spz"], { name: "Falsa" })).toBe(1);
    expect(s.h.errors()).toContain("no es un escaneo SPZ");
    expect(await s.tour("add", ["foto.spz"], { name: "Falsa", camera: "0,0,0" })).toBe(1);
    expect(s.h.errors()).toContain("--camera y --target van juntas");
    expect(s.h.requests.filter((r) => r.includes("/tour"))).toEqual([]);
  });

  it("edit, order y remove (con --yes, o preguntando)", async () => {
    const s = await setup();
    await s.tour("add", [await s.spz("a.spz", 10)], { name: "Exterior" });
    await s.tour("add", [await s.spz("b.spz", 20)], { name: "Living" });
    const [a, b] = await s.sceneIds();
    if (a === undefined || b === undefined) throw new Error("faltan vistas");

    expect(await s.tour("edit", [a.id], { name: "Jardín", camera: "1,2,3", target: "0,0,0" })).toBe(
      0,
    );
    expect(await s.tour("edit", [a.id], { camera: "ninguna", flip: false })).toBe(0);
    expect((await s.sceneIds())[0]).toMatchObject({
      name: "Jardín",
      startCamera: null,
      flip: false,
    });
    expect(await s.tour("edit", [a.id])).toBe(1);

    expect(await s.tour("order", [b.id, a.id])).toBe(0);
    expect((await s.sceneIds()).map((scene) => scene.name)).toEqual(["Living", "Jardín"]);

    expect(await s.tour("remove", [a.id], {}, false)).toBe(1);
    expect(s.asked[0]).toContain("¿Quitar la vista «Jardín»");
    expect(await s.tour("remove", [a.id], { yes: true })).toBe(0);
    expect(s.h.text()).toContain("Vista «Jardín» quitada");
    expect((await s.sceneIds()).map((scene) => scene.name)).toEqual(["Living"]);
  });

  it("por commander: listing tour <propiedad> list --json", async () => {
    const s = await setup();
    const program = new Command().exitOverride();
    register(program, {
      ...s.h.io,
      api: () => s.h.client,
      cwd: s.cwd,
      confirm: async () => false,
    } as unknown as Parameters<typeof register>[1]);
    // Por commander el `PUT` iría a la red (sin el doble del arnés): el add de punta a punta va arriba.
    await program.parseAsync(["listing", "tour", "P-001", "list", "--json"], { from: "user" });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(s.h.text())).toEqual([]);
  });
});

describe("parseVector", () => {
  it("tres números separados por coma", () => {
    expect(parseVector(" 0, 1.5 ,-2", "--camera")).toEqual([0, 1.5, -2]);
    for (const bad of ["", "1,2", "1,2,3,4", "a,b,c", "1,,2"]) {
      expect(() => parseVector(bad, "--camera"), bad).toThrow();
    }
  });
});
