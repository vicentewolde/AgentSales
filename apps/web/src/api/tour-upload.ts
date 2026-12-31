import {
  TOUR_SCENE_MAX_BYTES,
  type TourSceneJson,
  tourSceneResponseSchema,
  tourSceneUploadResponseSchema,
} from "@agentsales/api/contracts";
import { parseSpzHeader } from "@agentsales/core";
import { type ApiClient, ApiError, unwrap } from "./client.js";
import type { UploadDeps } from "./upload.js";

// Subir una vista del recorrido 3D desde el panel (spec F13 §4.5, ADR-0025): revisa la cabecera
// del SPZ antes de gastar la subida, calcula el sha256, pide la URL prefirmada, sube directo a R2
// con avance y avisa a la API (`complete`), que vuelve a revisar la cabecera.

/** Lo que se lee del comienzo del archivo para revisar la cabecera (como la API, D19). */
const HEAD_BYTES = 64 * 1024;

/**
 * Si el archivo parece un SPZ: gzip con la cabecera `NGSP` al descomprimir. `null` si sirve; si
 * no, el motivo. Sin `DecompressionStream` (un navegador viejo) no revisa: la API revisa igual.
 */
export async function checkSpzFile(file: Blob): Promise<string | null> {
  if (file.size === 0) return "El archivo está vacío.";
  if (file.size > TOUR_SCENE_MAX_BYTES) {
    return `El escaneo pasa de ${Math.round(TOUR_SCENE_MAX_BYTES / 1024 / 1024)} MB: expórtalo con menos detalle desde Scaniverse.`;
  }
  const notSpz = "El archivo no es un escaneo SPZ: expórtalo desde Scaniverse como .spz.";
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (head[0] !== 0x1f || head[1] !== 0x8b) return notSpz;
  if (typeof DecompressionStream === "undefined") return null;
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(head);
      controller.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < 16) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // Un gzip cortado (solo leímos el comienzo) termina en error: vale lo que salió antes.
  } finally {
    void reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return parseSpzHeader(bytes) === null ? notSpz : null;
}

export type TourUploadProgress = {
  phase: "checking" | "uploading" | "completing";
  sent: number;
  total: number;
};

/** Sube una vista y la deja lista; devuelve la vista (con sus puntos). */
export async function uploadTourScene(
  client: ApiClient,
  listingId: string,
  input: { file: File; name: string },
  options: UploadDeps & {
    signal: AbortSignal;
    onProgress?: (progress: TourUploadProgress) => void;
  },
): Promise<TourSceneJson> {
  const { file, name } = input;
  const total = file.size;
  options.onProgress?.({ phase: "checking", sent: 0, total });
  const problem = await checkSpzFile(file);
  if (problem !== null) throw new ApiError(problem, "TOUR_SCENE_FILE_INVALID");
  const sha256 = await options.hash(file);
  const { scene, upload } = await unwrap(
    client.listings[":id"].tour.scenes.$post(
      { param: { id: listingId }, json: { name, size: total, sha256 } },
      { init: { signal: options.signal } },
    ),
    tourSceneUploadResponseSchema,
  );
  if (upload !== null) {
    options.onProgress?.({ phase: "uploading", sent: 0, total });
    try {
      await options.transport({
        url: upload.url,
        headers: upload.headers,
        body: file,
        signal: options.signal,
        onProgress: (sent) => options.onProgress?.({ phase: "uploading", sent, total }),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ApiError(
        `No se pudo subir ${file.name}: ${error instanceof Error ? error.message : String(error)}`,
        "UPLOAD_FAILED",
      );
    }
  } else if (scene.status === "ready") {
    return scene;
  }
  options.onProgress?.({ phase: "completing", sent: total, total });
  const done = await unwrap(
    client.listings[":id"].tour.scenes[":sceneId"].complete.$post(
      { param: { id: listingId, sceneId: scene.id } },
      { init: { signal: options.signal } },
    ),
    tourSceneResponseSchema,
  );
  return done.scene;
}
