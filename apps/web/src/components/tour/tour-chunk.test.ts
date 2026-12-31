import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// F13 §4.5, D22 (ADR-0050): three.js y Spark van en un trozo aparte que se pide con `import()` al
// tocar «Recorrido 3D». Solo `TourViewer.tsx` los importa, y a `TourViewer` nadie lo importa de
// forma estática (solo `TourDialog`, con `import()`): así no entran en el trozo del panel.

const SRC = join(import.meta.dirname, "../..");

function appFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return appFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const staticImports = (source: string) =>
  [...source.matchAll(/^(?:import|export)\s+(?!type\s)[\s\S]*?\s+from\s+"([^"]+)"/gm)].map(
    (match) => match[1] ?? "",
  );

describe("el visor 3D en su propio trozo", () => {
  it("solo TourViewer importa three y Spark, y nadie importa TourViewer de forma estática", () => {
    const heavy = /^(three(\/.*)?|@sparkjsdev\/spark)$/;
    const offending = appFiles().flatMap((file) => {
      const name = relative(SRC, file);
      return staticImports(readFileSync(file, "utf8"))
        .filter(
          (module) =>
            (heavy.test(module) && !name.endsWith("TourViewer.tsx")) ||
            /TourViewer(\.js)?$/.test(module),
        )
        .map((module) => `${name}: ${module}`);
    });
    expect(offending).toEqual([]);
  });

  it("TourDialog lo pide con import()", () => {
    const source = readFileSync(join(import.meta.dirname, "TourDialog.tsx"), "utf8");
    expect(source).toMatch(/import\("\.\/TourViewer\.js"\)/);
  });
});
