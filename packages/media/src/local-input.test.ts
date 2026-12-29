import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOCAL_INPUT_ONLY } from "./run.js";

// Revisión del 29-dic (M4): ffmpeg y ffprobe solo leen archivos locales. Si alguien agrega una
// entrada nueva sin la lista de protocolos, este test lo avisa.

describe("las entradas de ffmpeg y ffprobe", () => {
  it("la lista permite solo archivos y pipes", () => {
    expect(LOCAL_INPUT_ONLY).toEqual(["-protocol_whitelist", "file,pipe"]);
  });

  for (const file of ["video.ts", "image.ts"]) {
    it(`${file}: cada "-i" de un archivo lleva la lista de protocolos antes`, () => {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const inputs = [...source.matchAll(/"-i",\s*([^\]),\n]+)/g)];
      expect(inputs.length).toBeGreaterThan(0);
      for (const match of inputs) {
        // La pista silenciosa es un generador interno (lavfi), no un archivo.
        if (match[1]?.includes("anullsrc")) continue;
        const before = source.slice(Math.max(0, (match.index ?? 0) - 40), match.index);
        expect(before, `${file}: ${match[0]}`).toContain("LOCAL_INPUT_ONLY");
      }
    });
  }

  it("ffprobe también lleva la lista", () => {
    const source = readFileSync(new URL("./video.ts", import.meta.url), "utf8");
    expect(source).toMatch(/"error",\s*\.\.\.LOCAL_INPUT_ONLY,\s*"-print_format"/);
  });
});
