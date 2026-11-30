import type { AbortSignalLike } from "../abort.js";
import type { PlatformTokenRefresher } from "./token-refresher.js";

/**
 * Lo que entrega Google al canjear el código (`youtube.md` §3). Secretos: los tokens nunca van a
 * un log ni a un error.
 */
export type YouTubeCodeExchange = {
  /** Vale ~1 h (`expires_in`). */
  accessToken: string;
  /** Llega con `access_type=offline` y `prompt=consent`; Google no lo suele rotar. */
  refreshToken: string;
  /** Los permisos concedidos (`scope`, separados por espacios). */
  scopes: string[];
  accessTokenExpiresAt: Date;
  /** Cuándo vence el `refreshToken`, si Google lo informa (`refresh_token_expires_in`, en Testing). */
  refreshTokenExpiresAt: Date | null;
};

/** El canal del token (`channels.list?part=snippet&mine=true`). */
export type YouTubeChannel = { id: string; title: string };

/**
 * OAuth de Google para YouTube (F9.8, ADR-0045): lo implementa `createYouTubeAuth` de
 * `@agentsales/publishers/youtube` con `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` y
 * `YOUTUBE_REDIRECT_URI`. Es además la renovación del token (`PlatformTokenRefresher`): Google
 * normalmente no rota el refresh token, y si no llega otro, devuelve el mismo. Los errores son
 * `AppError` `YOUTUBE_*`: nunca llevan tokens, el secret ni el código.
 */
export interface YouTubeAuth extends PlatformTokenRefresher {
  /** La URL de autorización, con el `state` firmado, `access_type=offline` y `prompt=consent`. */
  authorizeUrl(state: string): string;
  /**
   * Canjea el código (sirve una vez). `YOUTUBE_AUTH_INVALID` si Google no lo acepta (venció, se
   * usó o la dirección de retorno no coincide): se conecta de nuevo.
   */
  exchangeCode(code: string, options?: { signal?: AbortSignalLike }): Promise<YouTubeCodeExchange>;
  /** El canal del token. `YOUTUBE_NO_CHANNEL` si la cuenta de Google no tiene canal. */
  channel(accessToken: string, options?: { signal?: AbortSignalLike }): Promise<YouTubeChannel>;
  /**
   * Revoca el acceso en Google (`oauth2.googleapis.com/revoke`), al desconectar: lo exige la
   * política de YouTube API Services. Un token que Google ya no reconoce cuenta como revocado.
   */
  revoke(token: string, options?: { signal?: AbortSignalLike }): Promise<void>;
}
