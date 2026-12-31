import { gzipSync } from "node:zlib";
import { parseSpzHeader } from "@agentsales/core";
import { syntheticSpzBytes } from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { createTourSceneHeadReader, gunzipHead, readStreamHead } from "./splat.js";

// F13-T19 (spec F13 §4.5, D19): leer la cabecera de un SPZ descomprimiendo solo el comienzo.

const spz = (pointCount: number) =>
  new Uint8Array(gzipSync(syntheticSpzBytes({ pointCount, extraBytes: 200_000 })));

async function* chunks(bytes: Uint8Array, size: number) {
  for (let start = 0; start < bytes.byteLength; start += size) {
    yield bytes.subarray(start, start + size);
  }
}

describe("gunzipHead", () => {
  it("descomprime el comienzo de un SPZ aunque esté cortado", async () => {
    const whole = spz(432_620);
    const head = await gunzipHead(whole.subarray(0, 200));
    expect(head === null ? null : parseSpzHeader(head)?.pointCount).toBe(432_620);
  });

  it("lo que no es gzip es null", async () => {
    expect(await gunzipHead(syntheticSpzBytes())).toBeNull();
    expect(await gunzipHead(new Uint8Array([0x1f, 0x8b, 0, 0, 0]))).toBeNull();
  });

  it("no infla más de lo pedido (una bomba no ocupa memoria)", async () => {
    const bomb = new Uint8Array(gzipSync(new Uint8Array(50_000_000)));
    const head = await gunzipHead(bomb);
    expect(head?.byteLength).toBe(64);
  });
});

describe("createTourSceneHeadReader", () => {
  it("lee solo el comienzo del objeto y suelta el stream", async () => {
    const whole = spz(1234);
    let yielded = 0;
    const storage = {
      getStream: async () =>
        (async function* () {
          for await (const chunk of chunks(whole, 1000)) {
            yielded += chunk.byteLength;
            yield chunk;
          }
        })(),
    };
    const head = await createTourSceneHeadReader(storage)("ruta.spz");
    expect(head === null ? null : parseSpzHeader(head)?.pointCount).toBe(1234);
    expect(yielded).toBeLessThanOrEqual(65 * 1024);
  });

  it("readStreamHead corta en el máximo", async () => {
    const head = await readStreamHead(chunks(new Uint8Array(10_000), 3000), 4000);
    expect(head.byteLength).toBe(4000);
  });
});
