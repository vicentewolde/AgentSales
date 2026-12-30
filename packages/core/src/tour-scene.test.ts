import { describe, expect, it } from "vitest";
import { syntheticSpzBytes } from "./testing/index.js";
import {
  isGzip,
  normalizeTourSceneName,
  parseSpzHeader,
  TOUR_SCENE,
  tourCameraSchema,
  tourScenePath,
} from "./tour-scene.js";

// F13-T18 (spec F13 §4.5): la cabecera SPZ, el nombre y la cámara de una vista del recorrido 3D.

describe("parseSpzHeader", () => {
  it("lee la versión, los puntos y el grado de un SPZ descomprimido", () => {
    expect(
      parseSpzHeader(syntheticSpzBytes({ version: 3, pointCount: 432_620, shDegree: 3 })),
    ).toEqual({ version: 3, pointCount: 432_620, shDegree: 3 });
  });

  it("rechaza lo que no es un SPZ que el visor pueda mostrar", () => {
    const wrongMagic = syntheticSpzBytes();
    wrongMagic[0] = 0x50;
    expect(parseSpzHeader(wrongMagic)).toBeNull();
    expect(parseSpzHeader(syntheticSpzBytes().subarray(0, 15))).toBeNull();
    expect(parseSpzHeader(syntheticSpzBytes({ version: 9 }))).toBeNull();
    expect(parseSpzHeader(syntheticSpzBytes({ pointCount: 0 }))).toBeNull();
    expect(parseSpzHeader(syntheticSpzBytes({ pointCount: TOUR_SCENE.maxPoints + 1 }))).toBeNull();
    expect(parseSpzHeader(syntheticSpzBytes({ shDegree: 5 }))).toBeNull();
  });

  it("lee desde un trozo de un arreglo más grande (byteOffset)", () => {
    const big = new Uint8Array(100);
    big.set(syntheticSpzBytes({ pointCount: 7 }).subarray(0, 16), 10);
    expect(parseSpzHeader(big.subarray(10, 26))?.pointCount).toBe(7);
  });
});

describe("una vista", () => {
  it("reconoce gzip por sus dos primeros bytes", () => {
    expect(isGzip(new Uint8Array([0x1f, 0x8b, 8]))).toBe(true);
    expect(isGzip(new Uint8Array([0x4e, 0x47]))).toBe(false);
  });

  it("limpia el nombre y rechaza uno vacío, largo o con caracteres de control", () => {
    expect(normalizeTourSceneName("  Living   y comedor ")).toBe("Living y comedor");
    expect(normalizeTourSceneName("   ")).toBeNull();
    expect(normalizeTourSceneName("a".repeat(TOUR_SCENE.nameMax + 1))).toBeNull();
    expect(normalizeTourSceneName("Ex\u0000terior")).toBeNull();
  });

  it("la cámara: tres números entre -1000 y 1000 y la posición distinta del objetivo", () => {
    expect(tourCameraSchema.safeParse({ position: [0, 1, 2], target: [0, 0, 0] }).success).toBe(
      true,
    );
    expect(tourCameraSchema.safeParse({ position: [1, 1, 1], target: [1, 1, 1] }).success).toBe(
      false,
    );
    expect(tourCameraSchema.safeParse({ position: [0, 0, 2000], target: [0, 0, 0] }).success).toBe(
      false,
    );
    expect(tourCameraSchema.safeParse({ position: [0, 0], target: [0, 0, 0] }).success).toBe(false);
    expect(
      tourCameraSchema.safeParse({ position: [0, Number.NaN, 0], target: [0, 0, 0] }).success,
    ).toBe(false);
  });

  it("la clave en R2 lleva el sha256 bajo la propiedad", () => {
    expect(tourScenePath("b1", "l1", "abc")).toBe("brokers/b1/listings/l1/tour/abc.spz");
  });
});
