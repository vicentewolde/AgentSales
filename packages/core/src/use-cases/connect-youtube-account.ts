import type { AbortSignalLike } from "../abort.js";
import type { Broker } from "../broker.js";
import { AppError } from "../errors.js";
import type { PlatformAccount } from "../platform-account.js";
import type { BrokerRepository } from "../ports/broker-repository.js";
import type { PlatformAccountRepository } from "../ports/platform-account-repository.js";
import type { YouTubeAuth } from "../ports/youtube-auth.js";
import {
  YOUTUBE_DEFAULT_PRIVACY,
  YOUTUBE_SCOPE,
  type YouTubeAccountMeta,
  type YouTubePrivacy,
  youtubeAccountMetaSchema,
  youtubePrivacyOf,
} from "../youtube/account.js";
import { requireBroker } from "./connect-account.js";

export type ConnectYouTubeAccountDeps = {
  brokers: Pick<BrokerRepository, "findBySlug">;
  /** `listByBroker`: reconectar el mismo canal conserva la privacidad que eligió el operador. */
  platformAccounts: Pick<PlatformAccountRepository, "upsertConnected" | "listByBroker">;
  /** El OAuth de Google: el canje del código y el canal del token. */
  youtube: Pick<YouTubeAuth, "exchangeCode" | "channel">;
  now?: () => Date;
};

/**
 * YouTube solo en las marcas propias del operador (F9.8, ADR-0045 punto 1): así la app de Google no
 * pasa de 100 usuarios ni necesita la verificación. `FORBIDDEN` (403) en un corredor que no es
 * propio.
 */
export function assertYouTubeAllowed(broker: Pick<Broker, "operatorOwned" | "slug">): void {
  if (!broker.operatorOwned) {
    throw new AppError("FORBIDDEN", "YouTube se conecta solo en las marcas propias del operador", {
      details: { broker: broker.slug },
    });
  }
}

/**
 * Conecta el canal de YouTube de una marca propia con el código del OAuth de Google (F9.8). Quien
 * llama ya verificó el `state` (firmado, de YouTube, vigente y de un solo uso):
 * 1. el corredor (`broker`, su slug) tiene que existir (`BROKER_NOT_FOUND`) y ser propio
 *    (`FORBIDDEN`);
 * 2. canjea el código y **exige** `youtube.force-ssl` (`YOUTUBE_PERMISSION_DENIED`: el usuario pudo
 *    desmarcarlo en la pantalla de Google);
 * 3. lee el canal del token (`YOUTUBE_NO_CHANNEL` si la cuenta de Google no tiene canal);
 * 4. lo guarda conectado con el par cifrado (`{ accessToken, refreshToken }`), el canal como
 *    `external_account_id`, su nombre a la vista, `token_expires_at` = el vencimiento del refresh
 *    token si Google lo informa (en *Testing*, 7 días) y la privacidad `unlisted` (o la que ya tenía
 *    ese canal en el corredor). Otro canal de YouTube del corredor queda desconectado en el mismo
 *    paso.
 * Los errores de Google (`YOUTUBE_*`) pasan tal cual; ninguno lleva el código ni los tokens.
 */
export async function connectYouTubeAccount(
  deps: ConnectYouTubeAccountDeps,
  { broker: slug, code, signal }: { broker: string; code: string; signal?: AbortSignalLike },
): Promise<PlatformAccount> {
  const broker = await requireBroker(deps.brokers, slug);
  assertYouTubeAllowed(broker);
  const now = deps.now ?? (() => new Date());
  const options = signal === undefined ? {} : { signal };

  const exchanged = await deps.youtube.exchangeCode(code, options);
  if (!exchanged.scopes.includes(YOUTUBE_SCOPE)) {
    throw new AppError(
      "YOUTUBE_PERMISSION_DENIED",
      "La cuenta de Google no dio el permiso de administrar los videos de YouTube: conecta de nuevo y deja marcado ese permiso",
      { details: { missing: [YOUTUBE_SCOPE], scopes: exchanged.scopes } },
    );
  }
  const channel = await deps.youtube.channel(exchanged.accessToken, options);

  const previous = (await deps.platformAccounts.listByBroker(broker.id, "youtube")).find(
    (account) => account.externalAccountId === channel.id,
  );
  const connectedAt = now();
  const meta: YouTubeAccountMeta = youtubeAccountMetaSchema.parse({
    channelTitle: channel.title,
    privacy: previous === undefined ? YOUTUBE_DEFAULT_PRIVACY : youtubePrivacyOf(previous.meta),
    scopes: exchanged.scopes,
    connectedAt: connectedAt.toISOString(),
    tokenRefreshedAt: null,
    accessTokenExpiresAt: exchanged.accessTokenExpiresAt.toISOString(),
  });
  return deps.platformAccounts.upsertConnected(
    {
      brokerId: broker.id,
      platform: "youtube",
      externalAccountId: channel.id,
      displayName: channel.title.trim() === "" ? `YouTube ${channel.id}` : channel.title.trim(),
      tokenExpiresAt: exchanged.refreshTokenExpiresAt,
      meta,
      credentials: { accessToken: exchanged.accessToken, refreshToken: exchanged.refreshToken },
    },
    { revokeOthers: true },
  );
}

export type SetYouTubePrivacyDeps = {
  platformAccounts: Pick<PlatformAccountRepository, "get" | "mergeMeta">;
};

/**
 * Cambia con qué privacidad suben los videos de una cuenta de YouTube (F9.8, ADR-0045 punto 5:
 * `accounts youtube-privacy <id> public|unlisted|private`). Solo el administrador (la ruta es
 * `admin`); pasar a `public` debe hacerse **después de la prueba E3**, y la CLI pregunta antes. No
 * cambia los videos ya subidos. Errores (no reintentables): `ACCOUNT_NOT_FOUND` y
 * `ACCOUNT_PRIVACY_NOT_SUPPORTED` (409) si la cuenta no es de YouTube. Devuelve la cuenta y si
 * cambió.
 */
export async function setYouTubePrivacy(
  deps: SetYouTubePrivacyDeps,
  { accountId, privacy }: { accountId: string; privacy: YouTubePrivacy },
): Promise<{ account: PlatformAccount; changed: boolean }> {
  const account = await deps.platformAccounts.get(accountId);
  if (account === null) {
    throw new AppError("ACCOUNT_NOT_FOUND", `No existe la cuenta ${accountId}`, {
      details: { accountId },
    });
  }
  if (account.platform !== "youtube") {
    throw new AppError(
      "ACCOUNT_PRIVACY_NOT_SUPPORTED",
      "La privacidad de los videos se elige solo en una cuenta de YouTube",
      { details: { accountId, platform: account.platform } },
    );
  }
  if (account.meta.privacy === privacy) return { account, changed: false };
  return { account: await deps.platformAccounts.mergeMeta(accountId, { privacy }), changed: true };
}
