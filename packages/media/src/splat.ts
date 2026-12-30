import { createGunzip } from "node:zlib";
import { isGzip, type MediaStorage, TOUR_SCENE, type TourSceneHeadReader } from "@agentsales/core";

// La cabecera de un escaneo SPZ del recorrido 3D (spec F13 §4.5, D19): un SPZ es gzip, así que
// para leer sus primeros bytes hay que descomprimir solo el comienzo. Liviano (solo `node:zlib`):
// lo usan la API al completar una vista y la CLI antes de subirla, sin cargar sharp ni ffmpeg.

/** Cuánto se descomprime como mucho: la cabecera son 16 bytes; con 64 sobra. */
const HEAD_BYTES = 64;

/**
 * Descomprime el comienzo de un gzip (aunque esté cortado) y devuelve hasta `wanted` bytes, o
 * `null` si no es gzip o no sale nada. Se detiene apenas tiene lo pedido: un archivo que se infla
 * mucho (una bomba) no llega a ocupar memoria.
 */
export function gunzipHead(
  compressed: Uint8Array,
  wanted = HEAD_BYTES,
): Promise<Uint8Array | null> {
  if (!isGzip(compressed)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const gunzip = createGunzip();
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (value: Uint8Array | null) => {
      if (done) return;
      done = true;
      gunzip.destroy();
      resolve(value);
    };
    const collected = () => {
      const all = Buffer.concat(chunks);
      return all.byteLength === 0 ? null : new Uint8Array(all.subarray(0, wanted));
    };
    gunzip.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.byteLength;
      if (total >= wanted) finish(collected());
    });
    // Un archivo cortado (solo leímos el comienzo) termina en error: vale lo que salió antes.
    gunzip.on("error", () => finish(collected()));
    gunzip.on("end", () => finish(collected()));
    gunzip.end(compressed);
  });
}

/** Lee hasta `maxBytes` del comienzo de un stream y lo suelta (no lee el resto). */
export async function readStreamHead(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    total += chunk.byteLength;
    if (total >= maxBytes) break;
  }
  return new Uint8Array(Buffer.concat(chunks).subarray(0, maxBytes));
}

/**
 * `TourSceneHeadReader` sobre R2 (F13-T19): pide el objeto en streaming, lee solo
 * `TOUR_SCENE.headReadBytes` y los descomprime en parte. `null` si no es gzip.
 */
export function createTourSceneHeadReader(
  storage: Pick<MediaStorage, "getStream">,
): TourSceneHeadReader {
  return async (storagePath) => {
    const stream = await storage.getStream(storagePath);
    return gunzipHead(await readStreamHead(stream, TOUR_SCENE.headReadBytes));
  };
}
