import { z } from "zod";

// El recorrido 3D propio de una propiedad (spec F13 §4.5, ADR-0050): escaneos *Gaussian splat* en
// formato SPZ (los exporta Scaniverse), cada uno una **vista** con nombre, orden, punto inicial de
// cámara opcional y la opción de darla vuelta. Van en su propia tabla, no en `media` (D18): la
// preparación, los publicadores y la IA no los ven.

/** Topes y tiempos del recorrido 3D (spec F13 §4.5). */
export const TOUR_SCENE = {
  /** Tamaño máximo de un archivo SPZ: 60 MB (los de Huelquén pesan de 3 a 11 MB). */
  maxBytes: 60 * 1024 * 1024,
  /** Vistas por propiedad (pendientes y listas). */
  maxScenes: 8,
  /** Largo del nombre de una vista («Exterior», «Living y comedor»). */
  nameMax: 40,
  /** Vida de la URL de subida y de las de lectura (1 hora, como las fotos de la página). */
  urlTtlSeconds: 60 * 60,
  /** Lo que la API lee del comienzo del objeto para validar la cabecera (D19). */
  headReadBytes: 64 * 1024,
  /** Puntos de un escaneo: al menos uno y como mucho 20 millones (uno de Huelquén tiene 432 mil). */
  maxPoints: 20_000_000,
  /** El tipo con que se firma y se sube el archivo. */
  contentType: "application/octet-stream",
} as const;

/** Estados de una vista: `pending` hasta que la API revisa lo subido; `ready` se muestra. */
export const TOUR_SCENE_STATUSES = ["pending", "ready"] as const;
export type TourSceneStatus = (typeof TOUR_SCENE_STATUSES)[number];

/** Una coordenada de la cámara: un número finito entre -1000 y 1000 (metros del escaneo). */
const coordinate = z.number().min(-1000).max(1000);
const vector = z.tuple([coordinate, coordinate, coordinate]);

/**
 * El punto inicial de la cámara (D21): dónde está (`position`) y hacia dónde mira (`target`), en
 * las coordenadas del escaneo. Los dos puntos no pueden ser el mismo (los controles de órbita giran
 * alrededor del objetivo).
 */
export const tourCameraSchema = z
  .object({ position: vector, target: vector })
  .refine(({ position, target }) => position.some((value, index) => value !== target[index]), {
    message: "La cámara y el punto al que mira no pueden ser el mismo",
  });
export type TourCamera = z.infer<typeof tourCameraSchema>;

/** Sin punto inicial: la cámara parte en el origen (donde estaba el teléfono) mirando adelante. */
export const DEFAULT_TOUR_CAMERA: TourCamera = { position: [0, 0, 0], target: [0, 0, -1] };

/** Una vista del recorrido (`listing_tour_scenes`). */
export const tourSceneSchema = z.object({
  id: z.string(),
  brokerId: z.string(),
  listingId: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  status: z.enum(TOUR_SCENE_STATUSES),
  storagePath: z.string(),
  bytes: z.number().int().nonnegative(),
  /** sha256 del archivo, en hexadecimal: su identidad (va en la clave de R2). */
  checksum: z.string(),
  /** Los puntos del escaneo, leídos de su cabecera al completar; `null` mientras está pendiente. */
  pointCount: z.number().int().nullable(),
  startCamera: tourCameraSchema.nullable(),
  /** Dar vuelta la escena (algunos exportes quedan cabeza abajo). */
  flip: z.boolean(),
  createdAt: z.date(),
});
export type TourScene = z.infer<typeof tourSceneSchema>;

/** La clave en R2 de una vista: por su sha256, como los originales de un aviso. */
export const tourScenePath = (brokerId: string, listingId: string, sha256: string): string =>
  `brokers/${brokerId}/listings/${listingId}/tour/${sha256}.spz`;

// biome-ignore lint/suspicious/noControlCharactersInRegex: justamente se buscan caracteres de control.
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * El nombre de una vista, limpio (sin espacios de más), o `null` si no sirve: vacío, con
 * caracteres de control o de más de `TOUR_SCENE.nameMax` caracteres.
 */
export function normalizeTourSceneName(name: string): string | null {
  const clean = name.replace(/\s+/g, " ").trim();
  if (clean === "" || CONTROL.test(name) || [...clean].length > TOUR_SCENE.nameMax) return null;
  return clean;
}

/** Los dos primeros bytes de un archivo gzip (un SPZ es gzip). */
export const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

/** `NGSP`: los 4 primeros bytes de un SPZ ya descomprimido. */
export const SPZ_MAGIC = [0x4e, 0x47, 0x53, 0x50] as const;
/** La cabecera de un SPZ descomprimido: magia, versión y puntos (uint32) y 4 bytes más. */
export const SPZ_HEADER_BYTES = 16;
/** Las versiones del formato que conoce el visor (Scaniverse exporta la 2 o la 3). */
export const SPZ_VERSIONS = [1, 2, 3] as const;

export type SpzHeader = { version: number; pointCount: number; shDegree: number };

/**
 * Lee la cabecera de un SPZ **ya descomprimido** (sus primeros 16 bytes, en little endian):
 * `NGSP`, la versión (1 a 3), el número de puntos (1 a `TOUR_SCENE.maxPoints`) y el grado de los
 * armónicos esféricos (0 a 4). `null` si no es un SPZ que el visor pueda mostrar.
 */
export function parseSpzHeader(bytes: Uint8Array): SpzHeader | null {
  if (bytes.byteLength < SPZ_HEADER_BYTES) return null;
  if (!SPZ_MAGIC.every((value, index) => bytes[index] === value)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  const pointCount = view.getUint32(8, true);
  const shDegree = view.getUint8(12);
  if (!(SPZ_VERSIONS as readonly number[]).includes(version)) return null;
  if (pointCount < 1 || pointCount > TOUR_SCENE.maxPoints) return null;
  if (shDegree > 4) return null;
  return { version, pointCount, shDegree };
}
