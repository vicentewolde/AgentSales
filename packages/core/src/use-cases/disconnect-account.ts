import type { AbortSignalLike } from "../abort.js";
import type { Platform } from "../enums.js";
import { AppError } from "../errors.js";
import { manualConfirmPending, marketplaceProfileActionPending } from "../marketplace/limits.js";
import {
  isManualMarketplaceAccount,
  type PlatformAccount,
  usesSessionProfile,
} from "../platform-account.js";
import type { JobQueue } from "../ports/job-queue.js";
import type { PlatformAccountRepository } from "../ports/platform-account-repository.js";
import type { PublicationRepository } from "../ports/publication-repository.js";

/** Revoca un token en la plataforma al desconectar (F9.8: YouTube, `oauth2.googleapis.com/revoke`). */
export type TokenRevoker = {
  revoke(token: string, options?: { signal?: AbortSignalLike }): Promise<void>;
};

export type DisconnectAccountDeps = {
  /** `getCredentials`: el token que se revoca en la plataforma antes de borrarlo (F9.8). */
  platformAccounts: Pick<PlatformAccountRepository, "get" | "disconnect" | "getCredentials">;
  /**
   * Las plataformas que exigen revocar el acceso al desconectar (F9.8: YouTube, por la política de
   * YouTube API Services). Sin la de la plataforma, no se revoca nada (las demás redes).
   */
  revokers?: Readonly<Partial<Record<Platform, TokenRevoker>>>;
  /** Marketplace: para no desconectar con un formulario esperando el clic final (spec F5 §4.2). */
  publications: Pick<PublicationRepository, "listByStatus">;
  /** Marketplace: el borrado del perfil lo hace el worker (`marketplace.profile`, ADR-0017). */
  queue: Pick<JobQueue, "enqueue">;
  /**
   * Si el ambiente permite el formulario automático (`marketplaceAutomation`, config): en producción
   * no hay perfiles en el disco, así que desconectar una cuenta de perfil no pide confirmación ni
   * encola un borrado (spec F8 §4.10).
   */
  marketplaceAutomation: boolean;
};

/**
 * Desconecta una cuenta (spec F3 §4.6, `POST /accounts/:id/disconnect`): queda en `revoked` y sin
 * credenciales. La fila no se borra, porque la referencian sus publicaciones; las pendientes quedan
 * con `ACCOUNT_NOT_CONNECTED` hasta descartarlas o reconectar. Desconectar una ya desconectada no
 * cambia nada. Una que no existe es `ACCOUNT_NOT_FOUND` (404).
 *
 * Marketplace (spec F5 §4.2, ADR-0017), además:
 * - exige `confirmed` (borra el perfil, con la sesión de Facebook) → `DISCONNECT_NOT_CONFIRMED`
 *   (en producción no hay perfil en el disco: ni se pide ni se encola nada, F8-T20);
 * - con una publicación de la cuenta esperando el clic final → `MANUAL_CONFIRM_PENDING` (primero
 *   el operador dice si la publicó), y con una que se está llenando → `PUBLICATION_IN_PROGRESS`;
 * - encola **primero** `marketplace.profile` (`forget`): el worker, dueño del perfil, cierra sus
 *   ventanas y borra la carpeta (borrar un perfil todavía conectado no hace daño: la base se cambia
 *   enseguida). Si la cola ya tiene otra acción del perfil esperando (`null`, cola `stately`),
 *   `MARKETPLACE_PROFILE_ACTION_PENDING` (409) sin tocar la base: se reintenta en un momento. Un
 *   `forget` detrás de un login en curso espera su turno, y ese login no conecta (vio la
 *   desconexión). Se encola también si ya estaba desconectada (idempotente: repara un borrado que
 *   falló). Después, la cuenta pasa a `revoked`.
 *
 * YouTube (F9.8, ADR-0045 punto 7): con credenciales, **antes** de borrarlas revoca el acceso en
 * Google (el refresh token, que revoca también el de acceso). Un token que Google ya no reconoce
 * cuenta como revocado; si Google no responde, el error sube (reintentable) y la cuenta sigue
 * conectada, para no borrar un acceso que sigue vivo en Google.
 */
export async function disconnectAccount(
  deps: DisconnectAccountDeps,
  {
    accountId,
    confirmed = false,
    signal,
  }: { accountId: string; confirmed?: boolean; signal?: AbortSignalLike },
): Promise<PlatformAccount> {
  const account = await deps.platformAccounts.get(accountId);
  if (account === null) {
    throw new AppError("ACCOUNT_NOT_FOUND", `No existe la cuenta ${accountId}`, {
      details: { accountId },
    });
  }
  const marketplace = usesSessionProfile(account.platform);
  // A mano (F7, ADR-0023): sin perfil que borrar ni confirmación; las esperas sí cuentan.
  const profile = marketplace && !isManualMarketplaceAccount(account) && deps.marketplaceAutomation;
  if (marketplace) {
    if (profile && !confirmed) {
      throw new AppError(
        "DISCONNECT_NOT_CONFIRMED",
        "Desconectar Marketplace borra el perfil del navegador con la sesión de Facebook: confirma para seguir",
        { details: { accountId } },
      );
    }
    const waiting = (await deps.publications.listByStatus("awaiting_manual_confirm")).find(
      (publication) => publication.platformAccountId === accountId,
    );
    if (waiting !== undefined) throw manualConfirmPending(waiting.id, waiting.platform);
    const filling = (await deps.publications.listByStatus("publishing")).find(
      (publication) => publication.platformAccountId === accountId,
    );
    if (filling !== undefined) {
      throw new AppError(
        "PUBLICATION_IN_PROGRESS",
        "Se está llenando un formulario de Marketplace de esta cuenta: espera a que termine",
        { details: { publicationId: filling.id } },
      );
    }
    if (profile) {
      const queued = await deps.queue.enqueue(
        "marketplace.profile",
        { brokerId: account.brokerId, action: "forget" },
        { singletonKey: account.brokerId },
      );
      if (queued === null) throw marketplaceProfileActionPending(account.brokerId);
    }
  }
  const revoker = deps.revokers?.[account.platform];
  if (revoker !== undefined && account.hasCredentials) {
    const credentials = await deps.platformAccounts.getCredentials(accountId);
    const token = credentials.refreshToken ?? credentials.accessToken;
    if (token !== undefined) await revoker.revoke(token, signal === undefined ? {} : { signal });
  }
  return account.status === "revoked" && !account.hasCredentials
    ? account
    : deps.platformAccounts.disconnect(accountId);
}
