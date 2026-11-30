import { AppError } from "../errors.js";

/** El id de un video de YouTube: 11 caracteres de letras, dígitos, `_` y `-`. */
const VIDEO_ID = /^[\w-]{11}$/;

/**
 * Los enlaces de un video (F9.8): `youtube.com/watch?v=<id>` (con o sin `www.` o `m.`, y con otros
 * parámetros), `youtube.com/shorts/<id>` y `youtu.be/<id>`. Con una expresión y no con `URL`: core
 * no carga los tipos de Node ni del navegador.
 */
const WATCH_URL =
  /^https:\/\/(?:(?:www|m)\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=([\w-]{11})(?:[&#]\S*)?$/i;
const PATH_URL =
  /^https:\/\/(?:(?:(?:www|m)\.)?youtube\.com\/(?:shorts|live)\/|youtu\.be\/)([\w-]{11})\/?(?:[?#]\S*)?$/i;

/** El enlace de un Short. */
export const youtubeShortUrl = (videoId: string) => `https://www.youtube.com/shorts/${videoId}`;

/** El enlace de un video (sirve para cualquier video, también un Short). */
export const youtubeWatchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

/** Si es un id de video de YouTube. */
export const isYouTubeVideoId = (value: string): boolean => VIDEO_ID.test(value);

/**
 * Reconoce el enlace de un video que pega el operador al confirmar o resolver un resultado dudoso
 * (ADR-0029 puntos 8 y 9), **sin red**: el id es el `external_id` (el mismo que guarda el
 * publisher, con el que se borra). Lo demás es `PUBLISHED_URL_INVALID`, sin repetir lo recibido.
 * El enlace limpio es el de Short si se pegó uno de Short; si no, el de `watch`.
 */
export function parseYouTubeVideoUrl(value: string): { videoId: string; url: string } {
  const trimmed = value.trim();
  const watch = WATCH_URL.exec(trimmed)?.[1];
  if (watch !== undefined) return { videoId: watch, url: youtubeWatchUrl(watch) };
  const path = PATH_URL.exec(trimmed);
  const id = path?.[1];
  if (id !== undefined) {
    const short = /\/shorts\//i.test(trimmed);
    return { videoId: id, url: short ? youtubeShortUrl(id) : youtubeWatchUrl(id) };
  }
  throw new AppError(
    "PUBLISHED_URL_INVALID",
    "No es el enlace de un video de YouTube: en el video, usa Compartir > Copiar enlace (youtube.com/watch?v=…, youtube.com/shorts/… o youtu.be/…)",
    { details: { platform: "youtube" } },
  );
}
