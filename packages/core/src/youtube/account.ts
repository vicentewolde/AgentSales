import { z } from "zod";

// YouTube (spec F9.8, ADR-0045; `docs/integraciones/youtube.md`): el canal de una marca propia,
// conectado con el OAuth de Google. Solo posts de video, con la subida resumible de `videos.insert`.

/**
 * El único permiso que se pide (ADR-0045 punto 4): subir (`videos.insert`), leer el estado
 * (`videos.list`) y borrar (`videos.delete`, que `youtube.upload` no permite). Lo confirma E7.
 */
export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

/** Lo que se pide al autorizar (separado por espacios en la URL de Google). */
export const YOUTUBE_SCOPES = [YOUTUBE_SCOPE] as const;

/**
 * La privacidad con que sube cada video (`status.privacyStatus`, ADR-0045 punto 5): `unlisted` al
 * conectar, y `public` solo cuando el operador la cambia (después de la prueba E3).
 */
export const YOUTUBE_PRIVACY_STATUSES = ["public", "unlisted", "private"] as const;
export type YouTubePrivacy = (typeof YOUTUBE_PRIVACY_STATUSES)[number];

/** La privacidad de una cuenta recién conectada. */
export const YOUTUBE_DEFAULT_PRIVACY: YouTubePrivacy = "unlisted";

/**
 * `meta` de una cuenta de YouTube (F9.8), sin secretos:
 * - `channelTitle`: el nombre del canal (`channels.list?mine=true`); el id va en
 *   `external_account_id`;
 * - `privacy`: con qué privacidad sube los videos (`accounts youtube-privacy`);
 * - `scopes`: los que concedió Google (con `include_granted_scopes` pueden venir más);
 * - `accessTokenExpiresAt`: vence el `access_token` (~1 h); lo lee `ensureRotatingAccessToken`;
 * - `tokenRefreshedAt`: `null` hasta la primera renovación;
 * - `mode: "manual"` (ADR-0029 punto 9) la deja a mano, sin llamar a Google.
 */
export const youtubeAccountMetaSchema = z.object({
  mode: z.enum(["api", "manual"]).optional(),
  channelTitle: z.string(),
  privacy: z.enum(YOUTUBE_PRIVACY_STATUSES),
  scopes: z.array(z.string()),
  connectedAt: z.iso.datetime(),
  tokenRefreshedAt: z.iso.datetime().nullable(),
  accessTokenExpiresAt: z.iso.datetime(),
});
export type YouTubeAccountMeta = z.infer<typeof youtubeAccountMetaSchema>;

/**
 * La privacidad de una cuenta, leída sola (una `meta` incompleta no impide publicar): si falta o no
 * se entiende, `unlisted`, lo más prudente.
 */
export function youtubePrivacyOf(meta: Record<string, unknown>): YouTubePrivacy {
  const parsed = z.enum(YOUTUBE_PRIVACY_STATUSES).safeParse(meta.privacy);
  return parsed.success ? parsed.data : YOUTUBE_DEFAULT_PRIVACY;
}
