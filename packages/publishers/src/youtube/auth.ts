import { YOUTUBE_SCOPES, type YouTubeAuth } from "@agentsales/core";
import { z } from "zod";
import {
  YOUTUBE_API_ORIGIN,
  YOUTUBE_AUTHORIZE_URL,
  YOUTUBE_PATHS,
  YOUTUBE_REFRESH_TIMEOUT_MS,
  YOUTUBE_REQUEST_TIMEOUT_MS,
  YOUTUBE_REVOKE_URL,
  YOUTUBE_TOKEN_URL,
} from "./constants.js";
import {
  isYouTubeRefreshRejected,
  oauthErrorOf,
  YOUTUBE_ERRORS,
  youtubeOAuthError,
} from "./errors.js";
import { parseYouTubeBody, youtubeApi, youtubeFetch, youtubeOAuth } from "./http.js";

export type YouTubeAuthOptions = {
  /** `YOUTUBE_CLIENT_ID` (va en la URL de autorización: no es secreto). */
  clientId: string;
  /** `YOUTUBE_CLIENT_SECRET`: solo viaja a Google en el cuerpo, nunca a un error. */
  clientSecret: string;
  /** `YOUTUBE_REDIRECT_URI`: igual, letra por letra, a la registrada en el cliente de Google. */
  redirectUri: string;
  /** Por defecto `https://www.googleapis.com` (el canal). */
  apiOrigin?: string;
  /** Tope del canje, el canal y revocar; por defecto `YOUTUBE_REQUEST_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Tope de la renovación (corre dentro del candado de la cuenta); por defecto 10 s. */
  refreshTimeoutMs?: number;
  now?: () => Date;
};

/** Un token: sin espacios y de un largo que cabe en una cabecera. */
const tokenSchema = z.string().regex(/^[\x21-\x7e]{1,4096}$/);
/** Segundos de vida: entero positivo (como número o texto con dígitos), hasta 2 años. */
const secondsSchema = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(
  z
    .number()
    .int()
    .positive()
    .max(2 * 366 * 24 * 60 * 60),
);
const scopeSchema = z
  .string()
  .optional()
  .catch(undefined)
  .transform((value) => (value ?? "").split(/\s+/).filter((scope) => scope !== ""));

/** La respuesta del canje (`youtube.md` §3): el refresh token llega con `access_type=offline`. */
const tokenResponseSchema = z.object({
  access_token: tokenSchema,
  refresh_token: tokenSchema.optional().catch(undefined),
  expires_in: secondsSchema,
  refresh_token_expires_in: secondsSchema.optional().catch(undefined),
  scope: scopeSchema,
});

/**
 * La renovación: Google normalmente **no** rota el refresh token (no lo devuelve); si llega uno, se
 * guarda ese. `refresh_token_expires_in` solo en apps en modo *Testing*.
 */
const refreshResponseSchema = z.object({
  access_token: tokenSchema,
  refresh_token: tokenSchema.optional().catch(undefined),
  expires_in: secondsSchema,
  refresh_token_expires_in: secondsSchema.optional().catch(undefined),
});

/** `channels.list?part=snippet&mine=true`: el canal del token (o ninguno). */
const channelsResponseSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        snippet: z.object({ title: z.string().max(500).optional() }).optional(),
      }),
    )
    .optional(),
});

/**
 * OAuth de Google para YouTube (puerto `YouTubeAuth` de core, spec F9.8, ADR-0045): autorización
 * en `accounts.google.com` con el scope `youtube.force-ssl`, `access_type=offline` (sin él no hay
 * refresh token), `prompt=consent` (para recibirlo de nuevo al reconectar) e
 * `include_granted_scopes=true`; canje y renovación en `oauth2.googleapis.com/token` con los datos
 * en el cuerpo (nunca en la URL); el canal con `channels.list?mine=true`; y revocar en
 * `oauth2.googleapis.com/revoke`. Solo `invalid_grant` al renovar es un rechazo
 * (`YOUTUBE_AUTH_EXPIRED`, `isRejected`). Ningún error lleva el secret, el código ni los tokens; no
 * escribe logs.
 */
export function createYouTubeAuth(options: YouTubeAuthOptions): YouTubeAuth {
  const apiOrigin = options.apiOrigin ?? YOUTUBE_API_ORIGIN;
  const timeoutMs = options.timeoutMs ?? YOUTUBE_REQUEST_TIMEOUT_MS;
  const refreshTimeoutMs = Math.min(
    timeoutMs,
    options.refreshTimeoutMs ?? YOUTUBE_REFRESH_TIMEOUT_MS,
  );
  const now = options.now ?? (() => new Date());
  const after = (seconds: number) => new Date(now().getTime() + seconds * 1000);

  return {
    authorizeUrl(state) {
      const url = new URL(YOUTUBE_AUTHORIZE_URL);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", options.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("state", state);
      return url.toString();
    },

    async exchangeCode(code, { signal } = {}) {
      const body = await youtubeOAuth(
        "exchangeCode",
        YOUTUBE_TOKEN_URL,
        {
          code: code.trim(),
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uri: options.redirectUri,
          grant_type: "authorization_code",
        },
        { signal, timeoutMs },
      );
      const tokens = parseYouTubeBody("exchangeCode", tokenResponseSchema, body);
      // Sin refresh token el canal no se puede renovar: con `prompt=consent` siempre llega.
      if (tokens.refresh_token === undefined) {
        throw YOUTUBE_ERRORS.unexpectedResponse("exchangeCode", "refresh_token_missing");
      }
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        scopes: tokens.scope,
        accessTokenExpiresAt: after(tokens.expires_in),
        refreshTokenExpiresAt:
          tokens.refresh_token_expires_in === undefined
            ? null
            : after(tokens.refresh_token_expires_in),
      };
    },

    async refresh(refreshToken, { signal } = {}) {
      const body = await youtubeOAuth(
        "refresh",
        YOUTUBE_TOKEN_URL,
        {
          client_id: options.clientId,
          client_secret: options.clientSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        },
        { signal, timeoutMs: refreshTimeoutMs },
      );
      const tokens = parseYouTubeBody("refresh", refreshResponseSchema, body);
      return {
        accessToken: tokens.access_token,
        // Google no suele rotarlo: sin uno nuevo, sigue valiendo el mismo.
        refreshToken: tokens.refresh_token ?? refreshToken,
        accessTokenExpiresAt: after(tokens.expires_in),
        refreshTokenExpiresAt:
          tokens.refresh_token_expires_in === undefined
            ? null
            : after(tokens.refresh_token_expires_in),
      };
    },

    isRejected: isYouTubeRefreshRejected,

    async channel(accessToken, { signal } = {}) {
      const url = new URL(YOUTUBE_PATHS.channels, apiOrigin);
      url.searchParams.set("part", "snippet");
      url.searchParams.set("mine", "true");
      const body = await youtubeApi(
        "channel",
        url,
        { method: "GET", accessToken },
        { signal, timeoutMs },
      );
      const [first] = parseYouTubeBody("channel", channelsResponseSchema, body).items ?? [];
      if (first === undefined) throw YOUTUBE_ERRORS.noChannel("channel");
      return { id: first.id, title: first.snippet?.title ?? "" };
    },

    async revoke(token, { signal } = {}) {
      const response = await youtubeFetch(
        "revoke",
        YOUTUBE_REVOKE_URL,
        { method: "POST", form: { token } },
        { signal, timeoutMs },
      );
      if (response.status >= 200 && response.status < 300) return;
      // Un token que Google ya no reconoce (vencido o revocado antes) ya no da acceso: revocado.
      if (response.status === 400 && oauthErrorOf(response.body) === "invalid_token") return;
      throw youtubeOAuthError("revoke", response.status, response.body);
    },
  };
}
