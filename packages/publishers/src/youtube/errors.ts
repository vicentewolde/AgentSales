import { AppError, isAppError } from "@agentsales/core";

// Los errores de YouTube y del OAuth de Google (spec F9.8 §4.2; `youtube.md` §7). Ninguno lleva un
// token, el secret de la app, el código de autorización, la URL de subida ni el mensaje de Google:
// solo el status, el `reason` de Google (un identificador) y la llamada.

const error = (
  code: string,
  message: string,
  retriable: boolean,
  details: Record<string, unknown> = {},
) => new AppError(code, message, { retriable, details });

/**
 * Los errores de red de Node que ocurren **antes** de conectar (el nombre no resuelve o el servidor
 * rechaza la conexión): no salió ningún byte.
 */
const PRE_CONNECT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
]);

/** El código de red de la causa de un `fetch` fallido (`TypeError` con `cause.code`), si lo hay. */
function networkCodeOf(caught: unknown): string | null {
  const cause = (caught as { cause?: unknown } | null)?.cause;
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/** Los errores sin respuesta de Google, o con una que no se lee. */
export const YOUTUBE_ERRORS = {
  /** No se llegó a conectar: no salió nada. */
  unreachable: (call: string) =>
    error("YOUTUBE_UNREACHABLE", "No se pudo conectar con YouTube: reintenta más tarde", true, {
      call,
    }),
  /** Se cortó, venció el tope o respondió un 5xx después de conectar. */
  unavailable: (call: string, reason: "network" | "timeout" | "server", httpStatus?: number) =>
    error("YOUTUBE_UNAVAILABLE", "YouTube no respondió: reintenta más tarde", true, {
      call,
      reason,
      ...(httpStatus === undefined ? {} : { httpStatus }),
    }),
  aborted: () => error("YOUTUBE_ABORTED", "Se cortó la llamada a YouTube", true),
  unexpectedResponse: (call: string, reason?: string) =>
    error("YOUTUBE_UNEXPECTED_RESPONSE", "YouTube respondió algo inesperado", false, {
      call,
      ...(reason === undefined ? {} : { reason }),
    }),
  /** El video no se pudo leer de R2 para subirlo. */
  mediaUnavailable: (mediaId: string, reason: string) =>
    error(
      "YOUTUBE_MEDIA_UNAVAILABLE",
      "No se pudo leer el video para subirlo a YouTube: reintenta más tarde",
      true,
      { mediaId, reason },
    ),
  /** La cuenta de Google no tiene canal de YouTube. */
  noChannel: (call: string) =>
    error(
      "YOUTUBE_NO_CHANNEL",
      "Esa cuenta de Google no tiene canal de YouTube: crea el canal o elige el de la marca y conecta de nuevo",
      false,
      { call },
    ),
  /**
   * La subida se cortó después de enviar el video y la sesión no dice si quedó (ADR-0029 punto 8):
   * nunca se sube otra vez sola. La publicación queda dudosa y la resuelve el operador.
   */
  outcomeUnknown: (reason: string) =>
    error(
      "YOUTUBE_PUBLISH_OUTCOME_UNKNOWN",
      "No se sabe si el video quedó en YouTube: revisa el canal en YouTube Studio y di si salió",
      false,
      { reason },
    ),
} as const;

/**
 * Lo que pasó con un `fetch` que no trajo respuesta: la señal (`YOUTUBE_ABORTED`), un error antes
 * de conectar (`YOUTUBE_UNREACHABLE`) o un corte o tope después (`YOUTUBE_UNAVAILABLE`).
 */
export function youtubeFetchFailure(
  call: string,
  caught: unknown,
  { aborted, timedOut }: { aborted: boolean; timedOut: boolean },
): AppError {
  if (aborted) return YOUTUBE_ERRORS.aborted();
  if (timedOut) return YOUTUBE_ERRORS.unavailable(call, "timeout");
  const network = networkCodeOf(caught);
  if (network !== null && PRE_CONNECT_ERROR_CODES.has(network)) {
    return YOUTUBE_ERRORS.unreachable(call);
  }
  return YOUTUBE_ERRORS.unavailable(call, "network");
}

/** Un identificador de Google tal como se guarda (nunca un texto libre). */
const codeSchema = /^[A-Za-z0-9_.]{1,80}$/;

/** El `error` del OAuth (`{ "error": "invalid_grant", … }`), o `null`. */
export function oauthErrorOf(body: unknown): string | null {
  const value = (body as { error?: unknown } | null)?.error;
  return typeof value === "string" && codeSchema.test(value) ? value : null;
}

/** El primer `reason` de un error de la API (`{ "error": { "errors": [{ "reason" }] } }`), o `null`. */
export function apiReasonOf(body: unknown): string | null {
  const nested = (body as { error?: unknown } | null)?.error;
  const errors = (nested as { errors?: unknown } | null)?.errors;
  const first = Array.isArray(errors) ? (errors[0] as { reason?: unknown } | undefined) : undefined;
  const reason = first?.reason ?? (nested as { status?: unknown } | null)?.status;
  return typeof reason === "string" && codeSchema.test(reason) ? reason : null;
}

/**
 * El `AppError` de un error del OAuth de Google (canje, renovación o revocar, `youtube.md` §3):
 * - `invalid_grant`: al renovar, `YOUTUBE_AUTH_EXPIRED` (el refresh token venció o se revocó: el
 *   **único** rechazo que deja la cuenta vencida); al canjear, `YOUTUBE_AUTH_INVALID`;
 * - `invalid_client` y `unauthorized_client`: `YOUTUBE_APP_CREDENTIALS_INVALID`;
 * - `access_denied`: `YOUTUBE_PERMISSION_DENIED`;
 * - 429: `YOUTUBE_RATE_LIMITED` (reintentable);
 * - 5xx o `server_error`/`temporarily_unavailable`: `YOUTUBE_UNAVAILABLE` (reintentable);
 * - otro: `YOUTUBE_REQUEST_REJECTED`.
 */
export function youtubeOAuthError(call: string, httpStatus: number, body: unknown): AppError {
  const oauthError = oauthErrorOf(body);
  const info = { call, httpStatus, ...(oauthError === null ? {} : { oauthError }) };
  if (oauthError === "invalid_grant") {
    return call === "refresh"
      ? error(
          "YOUTUBE_AUTH_EXPIRED",
          "Google ya no acepta el acceso del canal (venció o se revocó): reconéctalo",
          false,
          info,
        )
      : error(
          "YOUTUBE_AUTH_INVALID",
          "Google no aceptó el código de conexión (venció, ya se usó o la dirección de retorno no coincide): conecta de nuevo",
          false,
          info,
        );
  }
  if (oauthError === "invalid_client" || oauthError === "unauthorized_client") {
    return error(
      "YOUTUBE_APP_CREDENTIALS_INVALID",
      "Google no reconoce la app: revisa YOUTUBE_CLIENT_ID y YOUTUBE_CLIENT_SECRET",
      false,
      info,
    );
  }
  if (oauthError === "access_denied") {
    return error("YOUTUBE_PERMISSION_DENIED", "Google no dio el permiso pedido", false, info);
  }
  if (httpStatus === 429) {
    return error(
      "YOUTUBE_RATE_LIMITED",
      "Google limitó las llamadas: reintenta en un minuto",
      true,
      {
        ...info,
        waitMinutes: 1,
      },
    );
  }
  if (
    httpStatus >= 500 ||
    oauthError === "server_error" ||
    oauthError === "temporarily_unavailable"
  ) {
    return YOUTUBE_ERRORS.unavailable(call, "server", httpStatus);
  }
  return error(
    "YOUTUBE_REQUEST_REJECTED",
    `Google rechazó el pedido (${oauthError ?? httpStatus})`,
    false,
    info,
  );
}

/** Los `reason` de metadatos inválidos (`youtube.md` §7). */
const INVALID_METADATA: ReadonlySet<string> = new Set([
  "invalidTitle",
  "invalidDescription",
  "invalidTags",
  "invalidCategoryId",
  "invalidVideoMetadata",
  "defaultLanguageNotSet",
  "invalidRecordingDetails",
  "invalidFilename",
]);

/** Los `reason` de la cuota diaria del proyecto. */
const QUOTA: ReadonlySet<string> = new Set(["quotaExceeded", "dailyLimitExceeded"]);

/** Los `reason` de una cuenta de Google sin canal. */
const NO_CHANNEL: ReadonlySet<string> = new Set(["youtubeSignupRequired", "channelNotFound"]);

/**
 * El `AppError` de un error de la API (`youtube.md` §7), por el `reason` de Google primero y el
 * status después:
 * - 401: `YOUTUBE_AUTH_INVALID` con `reason: "access_token_invalid"` (el publisher pide otro token
 *   una vez; si se repite, la cuenta queda vencida);
 * - `quotaExceeded`: `YOUTUBE_QUOTA_EXCEEDED`, **sin reintento** (la cuota vuelve a medianoche del
 *   Pacífico);
 * - `uploadLimitExceeded`: `YOUTUBE_UPLOAD_LIMIT` (el tope de subidas del canal);
 * - `invalidTitle`, `invalidDescription` y los demás metadatos: `YOUTUBE_INVALID_METADATA`;
 * - `youtubeSignupRequired`/`channelNotFound`: `YOUTUBE_NO_CHANNEL`;
 * - `rateLimitExceeded`, `userRateLimitExceeded` o 429: `YOUTUBE_RATE_LIMITED` (reintentable);
 * - otro 403 (`forbidden`, `forbiddenPrivacySetting`, `insufficientPermissions`…):
 *   `YOUTUBE_FORBIDDEN`;
 * - 404 (`videoNotFound`): `YOUTUBE_NOT_FOUND`;
 * - 5xx: `YOUTUBE_UNAVAILABLE` (reintentable);
 * - otro 4xx: `YOUTUBE_REQUEST_REJECTED`.
 */
export function youtubeApiError(call: string, httpStatus: number, body: unknown): AppError {
  const reason = apiReasonOf(body);
  const info = { call, httpStatus, ...(reason === null ? {} : { youtubeReason: reason }) };
  if (httpStatus === 401) {
    return error(
      "YOUTUBE_AUTH_INVALID",
      "YouTube no aceptó el acceso del canal: reconéctalo",
      false,
      { ...info, reason: "access_token_invalid" },
    );
  }
  if (reason !== null && QUOTA.has(reason)) {
    return error(
      "YOUTUBE_QUOTA_EXCEEDED",
      "Se acabó la cuota diaria de la API de YouTube: se reinicia a medianoche, hora del Pacífico",
      false,
      info,
    );
  }
  if (reason === "uploadLimitExceeded") {
    return error(
      "YOUTUBE_UPLOAD_LIMIT",
      "El canal llegó a su límite de subidas de YouTube por ahora",
      false,
      info,
    );
  }
  if (reason !== null && INVALID_METADATA.has(reason)) {
    return error(
      "YOUTUBE_INVALID_METADATA",
      `YouTube no aceptó el título o la descripción (${reason})`,
      false,
      info,
    );
  }
  if (reason !== null && NO_CHANNEL.has(reason)) return YOUTUBE_ERRORS.noChannel(call);
  if (httpStatus === 429 || reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") {
    return error(
      "YOUTUBE_RATE_LIMITED",
      "YouTube limitó las llamadas: reintenta en un minuto",
      true,
      { ...info, waitMinutes: 1 },
    );
  }
  if (httpStatus === 403) {
    return error(
      "YOUTUBE_FORBIDDEN",
      `YouTube no dejó hacerlo con este canal (${reason ?? "forbidden"})`,
      false,
      info,
    );
  }
  if (httpStatus === 404) {
    return error("YOUTUBE_NOT_FOUND", "YouTube no encontró el video", false, info);
  }
  if (httpStatus >= 500) return YOUTUBE_ERRORS.unavailable(call, "server", httpStatus);
  return error(
    "YOUTUBE_REQUEST_REJECTED",
    `YouTube rechazó el pedido (${reason ?? httpStatus})`,
    false,
    info,
  );
}

/**
 * Si YouTube rechazó el `access_token` en una llamada (un 401): el publisher pide otro con el
 * rechazado (`rejectedToken`) y repite **una** vez.
 */
export const isYouTubeTokenRejected = (caught: unknown): boolean =>
  isAppError(caught) &&
  caught.code === "YOUTUBE_AUTH_INVALID" &&
  caught.details?.reason === "access_token_invalid";

/**
 * Si la renovación falló porque Google ya no acepta el refresh token (`invalid_grant`): solo eso
 * deja la cuenta vencida (ADR-0029 punto 11); la red, el tope o el par de la app no.
 */
export const isYouTubeRefreshRejected = (caught: unknown): boolean =>
  isAppError(caught) && caught.code === "YOUTUBE_AUTH_EXPIRED";
