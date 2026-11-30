// YouTube (spec F9.8, ADR-0045; `docs/integraciones/youtube.md`). Las cifras salen de la doc
// oficial (DOC en la nota); lo marcado NO VERIFICADO lo confirman las pruebas E2 a E7 del operador
// antes de publicar de verdad.

/** La autorización de Google (OAuth 2.0 de servidor web, `youtube.md` §3). */
export const YOUTUBE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/** El canje y la renovación del token. */
export const YOUTUBE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Revocar el acceso al desconectar (política de YouTube API Services, `youtube.md` §9). */
export const YOUTUBE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** La YouTube Data API v3 (y su subida). Los tests la dejan igual: msw intercepta el host. */
export const YOUTUBE_API_ORIGIN = "https://www.googleapis.com";

/** Las rutas de la API (`youtube.md` §4). */
export const YOUTUBE_PATHS = {
  channels: "/youtube/v3/channels",
  videos: "/youtube/v3/videos",
  /** La subida resumible de `videos.insert`. */
  upload: "/upload/youtube/v3/videos",
} as const;

/**
 * Categoría 28 (Ciencia y tecnología) por defecto (spec F9.8 §2): editable por cuenta más adelante.
 */
export const YOUTUBE_CATEGORY_ID = "28";

/** Los límites de un video y su texto (`youtube.md` §4.1, §4.2 y §5). */
export const YOUTUBE_LIMITS = {
  /** 256 GB por video. */
  videoBytes: 256 * 1024 * 1024 * 1024,
  /** La descripción: 5.000 **bytes** (UTF-8). */
  descriptionBytes: 5000,
  /** El título: 100 caracteres. */
  titleChars: 100,
  /** Un Short dura hasta 3 minutos (y es vertical o cuadrado). */
  shortSeconds: 180,
} as const;

/** Tope de cada llamada a la API (canal, estado, borrar, iniciar la sesión, consultarla). */
export const YOUTUBE_REQUEST_TIMEOUT_MS = 30_000;

/** Tope de la renovación del token: corre dentro del candado de credenciales (ADR-0029 punto 11). */
export const YOUTUBE_REFRESH_TIMEOUT_MS = 10_000;

/**
 * Tope del `PUT` con los bytes del video (en streaming desde R2): 10 minutos, dentro de los 15 que
 * vive el job de publicar. Si se pasa, la sesión se consulta y el reintento sigue desde lo recibido.
 */
export const YOUTUBE_UPLOAD_TIMEOUT_MS = 10 * 60_000;

/**
 * Los reintentos de la subida ante un 500, 502, 503 o 504 (`youtube.md` §4.1: espera exponencial):
 * después de cada espera se consulta la sesión y se sigue desde el byte siguiente.
 */
export const YOUTUBE_UPLOAD_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;

/**
 * La consulta del estado después de subir (`videos.list?part=status,processingDetails`): esperas
 * crecientes hasta el tope; si sigue procesando, el intento se reprograma
 * (`YOUTUBE_STILL_PROCESSING`) y vuelve a mirar sin subir otra vez.
 */
export const YOUTUBE_STATUS_POLL = {
  delaysMs: [3_000, 5_000, 5_000, 10_000, 10_000, 15_000, 15_000, 20_000, 20_000],
  /** Cuántos minutos esperar si al final sigue procesando. */
  retryMinutes: 5,
  /**
   * Cuántas consultas seguidas sin el video en `videos.list` (recién subido puede tardar en
   * aparecer) antes de darlo por perdido: `YOUTUBE_NOT_FOUND`, no reintentable.
   */
  missingLimit: 6,
} as const;
