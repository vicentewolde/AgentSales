import { inScope } from "../access.js";
import { AppError } from "../errors.js";
import {
  IG_DAILY_CAP_MAX,
  IG_DAILY_CAP_MIN,
  IG_SIGNATURE_MAX,
  type IgAccountSettings,
  type IgKeywordTrigger,
  type IgMessageStatus,
  INSTAGRAM_REPLY_SCOPES,
  normalizeKeyword,
  renderPrivateReply,
  replyTextProblem,
} from "../instagram-replies.js";
import { EMPTY_LISTING_PAGE, listingPagePath, publicListingTitle } from "../listing-page.js";
import { assertCan, scopeOf } from "../permissions.js";
import {
  instagramAccountMetaSchema,
  isManualAccount,
  type PlatformAccount,
} from "../platform-account.js";
import type { BrokerRepository } from "../ports/broker-repository.js";
import type { InstagramReplyRepository } from "../ports/instagram-reply-repository.js";
import type { ListingPageRepository } from "../ports/listing-page-repository.js";
import type { ListingRepository } from "../ports/listing-repository.js";
import type { PlatformAccountRepository } from "../ports/platform-account-repository.js";
import type { User } from "../user.js";

// La palabra clave de una propiedad y las respuestas de una cuenta (spec F13 §7.4.2, T07).

type Actor = Pick<User, "role" | "brokerId">;

/** Una palabra con la vista previa de su respuesta privada y lo que pasó con sus comentarios. */
export type IgKeywordView = {
  trigger: IgKeywordTrigger;
  /** La respuesta privada tal como saldría (con el enlace de la página, si tiene nombre). */
  preview: string;
  /** Comentarios de esa palabra por estado: respondidos, saltados y simulados (spec §7.4.2). */
  counts: { replied: number; skipped: number; simulated: number };
};

export type KeywordDeps = {
  listings: Pick<ListingRepository, "get">;
  listingPages: Pick<ListingPageRepository, "get">;
  platformAccounts: Pick<PlatformAccountRepository, "get">;
  igReplies: Pick<
    InstagramReplyRepository,
    "listTriggersByListing" | "upsertTrigger" | "deleteTrigger" | "triggerCounts"
  >;
  /** El origen de las páginas públicas, sin `/` final (`PUBLIC_URL`). */
  publicBaseUrl: string;
};

const notFound = (listingId: string) =>
  new AppError("LISTING_NOT_FOUND", `No existe el aviso ${listingId}`, { details: { listingId } });

async function loadListing(deps: Pick<KeywordDeps, "listings">, actor: Actor, listingId: string) {
  const listing = await deps.listings.get(listingId);
  if (listing === null || !inScope(scopeOf(actor), listing.brokerId)) throw notFound(listingId);
  assertCan(actor, "listings.manage", listing.brokerId);
  return listing;
}

/** Una cuenta de Instagram por la API del mismo corredor (las «a mano» no reciben comentarios). */
function checkAccount(account: PlatformAccount | null, brokerId: string): PlatformAccount {
  if (
    account === null ||
    account.brokerId !== brokerId ||
    account.platform !== "instagram" ||
    isManualAccount(account)
  ) {
    throw new AppError(
      "IG_ACCOUNT_INVALID",
      "La cuenta tiene que ser de Instagram por la API y del mismo corredor de la propiedad",
    );
  }
  return account;
}

async function viewOf(
  deps: KeywordDeps,
  trigger: IgKeywordTrigger,
  title: string,
  slug: string | null,
): Promise<IgKeywordView> {
  const { inbound, outbound } = await deps.igReplies.triggerCounts(trigger.id);
  const link = slug === null ? "{enlace}" : `${deps.publicBaseUrl}${listingPagePath(slug)}`;
  return {
    trigger,
    preview: renderPrivateReply(trigger.replyText, { title, link }),
    counts: {
      replied: (outbound.sent ?? 0) + (outbound.outcome_unknown ?? 0),
      skipped: inbound.skipped ?? 0,
      simulated: outbound.simulated ?? 0,
    },
  };
}

export type SetKeywordInput = {
  listingId: string;
  accountId: string;
  keyword: string;
  /** `null`: todos los posts de la cuenta. Sin el campo, el que tenía (o todos). */
  mediaExternalId?: string | null;
  /** `null`: el texto por defecto. Sin el campo, el que tenía. */
  replyText?: string | null;
  enabled: boolean;
};

/**
 * Guarda la palabra clave de una propiedad en una cuenta (spec §7.4.2): una por propiedad y cuenta.
 * Permiso `listings.manage`; lo ajeno no existe. La palabra se normaliza (`IG_KEYWORD_INVALID` si no
 * es una sola de 2 a 30 letras o números); el texto propio, hasta 600 caracteres y con `{enlace}`
 * (`IG_REPLY_TEXT_INVALID`). Encenderla exige la página pública encendida (`LISTING_PAGE_REQUIRED`);
 * una palabra ya usada en la cuenta con el mismo alcance es `IG_KEYWORD_TAKEN`. Nace apagada.
 */
export async function setKeywordTrigger(
  deps: KeywordDeps,
  actor: Actor,
  input: SetKeywordInput,
): Promise<IgKeywordView> {
  const listing = await loadListing(deps, actor, input.listingId);
  const keyword = normalizeKeyword(input.keyword);
  if (keyword === null) {
    throw new AppError(
      "IG_KEYWORD_INVALID",
      "La palabra clave es una sola palabra de 2 a 30 letras o números (sin espacios)",
    );
  }
  const account = checkAccount(await deps.platformAccounts.get(input.accountId), listing.brokerId);
  if (input.replyText !== undefined && input.replyText !== null) {
    const problem = replyTextProblem(input.replyText);
    if (problem !== null) throw new AppError("IG_REPLY_TEXT_INVALID", problem);
  }
  const mediaExternalId = input.mediaExternalId?.trim() || null;
  if (mediaExternalId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(mediaExternalId)) {
    throw new AppError("IG_MEDIA_ID_INVALID", "El id del post no es válido");
  }
  const page = (await deps.listingPages.get(listing.id)) ?? EMPTY_LISTING_PAGE;
  if (input.enabled && !page.enabled) {
    throw new AppError(
      "LISTING_PAGE_REQUIRED",
      "Para encender la palabra clave, la propiedad tiene que tener su página pública encendida",
    );
  }
  const current = (await deps.igReplies.listTriggersByListing(listing.id)).find(
    (t) => t.accountId === account.id,
  );
  const trigger = await deps.igReplies.upsertTrigger({
    brokerId: listing.brokerId,
    accountId: account.id,
    listingId: listing.id,
    keyword,
    mediaExternalId:
      input.mediaExternalId === undefined ? (current?.mediaExternalId ?? null) : mediaExternalId,
    replyText: input.replyText === undefined ? (current?.replyText ?? null) : input.replyText,
    enabled: input.enabled,
  });
  return viewOf(deps, trigger, publicListingTitle(listing), page.slug);
}

/** Las palabras de una propiedad (una por cuenta), con su vista previa y sus conteos. */
export async function getKeywordTriggers(
  deps: KeywordDeps,
  actor: Actor,
  listingId: string,
): Promise<IgKeywordView[]> {
  const listing = await loadListing(deps, actor, listingId);
  const page = (await deps.listingPages.get(listing.id)) ?? EMPTY_LISTING_PAGE;
  const triggers = await deps.igReplies.listTriggersByListing(listing.id);
  return Promise.all(
    triggers.map((trigger) => viewOf(deps, trigger, publicListingTitle(listing), page.slug)),
  );
}

/** Quita la palabra de una propiedad (de una cuenta, o de todas); devuelve cuántas quitó. */
export async function removeKeywordTrigger(
  deps: KeywordDeps,
  actor: Actor,
  listingId: string,
  accountId?: string,
): Promise<number> {
  const listing = await loadListing(deps, actor, listingId);
  const triggers = (await deps.igReplies.listTriggersByListing(listing.id)).filter(
    (t) => accountId === undefined || t.accountId === accountId,
  );
  for (const trigger of triggers) await deps.igReplies.deleteTrigger(trigger.id);
  return triggers.length;
}

export type AccountRepliesDeps = {
  platformAccounts: Pick<PlatformAccountRepository, "get">;
  brokers: Pick<BrokerRepository, "findById">;
  igReplies: Pick<InstagramReplyRepository, "getAccountSettings" | "setAccountSettings">;
};

export type SetAccountRepliesInput = {
  enabled: boolean;
  dailyCap?: number;
  leadsEnabled?: boolean;
  /** `null` quita la firma (vuelve al nombre del corredor). */
  signature?: string | null;
};

/** Los permisos de la cuenta que faltan para las respuestas (D7); todos si no se conocen. */
export function missingReplyScopes(account: Pick<PlatformAccount, "meta">): string[] {
  const meta = instagramAccountMetaSchema.safeParse(account.meta);
  const granted = meta.success ? (meta.data.permissions ?? []) : [];
  return INSTAGRAM_REPLY_SCOPES.filter((scope) => !granted.includes(scope));
}

/**
 * Enciende o apaga las respuestas de una cuenta (la tercera llave, D9) y fija su tope diario, si
 * anota interesados (P3) y con qué nombre firma (P2). Solo el administrador (`accounts.manage`).
 * Encender exige una cuenta de Instagram por la API, de un corredor propio, con los dos permisos
 * nuevos en el token (`IG_SCOPE_MISSING`). Nunca se llama sin la instrucción del operador.
 */
export async function setAccountReplies(
  deps: AccountRepliesDeps,
  actor: Actor,
  accountId: string,
  input: SetAccountRepliesInput,
): Promise<IgAccountSettings> {
  const account = await deps.platformAccounts.get(accountId);
  if (account === null || !inScope(scopeOf(actor), account.brokerId)) {
    throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta", { details: { accountId } });
  }
  assertCan(actor, "accounts.manage", account.brokerId);
  if (account.platform !== "instagram" || isManualAccount(account)) {
    throw new AppError(
      "IG_ACCOUNT_INVALID",
      "Las respuestas son para una cuenta de Instagram conectada por la API",
    );
  }
  const current = await deps.igReplies.getAccountSettings(account.id);
  if (current === null) {
    throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta", { details: { accountId } });
  }
  const dailyCap = input.dailyCap ?? current.dailyCap;
  if (!Number.isInteger(dailyCap) || dailyCap < IG_DAILY_CAP_MIN || dailyCap > IG_DAILY_CAP_MAX) {
    throw new AppError(
      "IG_DAILY_CAP_INVALID",
      `El tope diario va de ${IG_DAILY_CAP_MIN} a ${IG_DAILY_CAP_MAX} mensajes`,
    );
  }
  const signature =
    input.signature === undefined ? current.signature : input.signature?.trim() || null;
  if (signature !== null && signature.length > IG_SIGNATURE_MAX) {
    throw new AppError("IG_SIGNATURE_INVALID", `La firma va de 1 a ${IG_SIGNATURE_MAX} caracteres`);
  }
  if (input.enabled && !current.repliesEnabled) {
    const broker = await deps.brokers.findById(account.brokerId);
    if (broker === null || !broker.operatorOwned) {
      throw new AppError(
        "IG_ACCOUNT_INVALID",
        "Por ahora las respuestas se encienden solo en cuentas de un corredor propio (spec F13 §7.3)",
      );
    }
    const missing = missingReplyScopes(account);
    if (missing.length > 0) {
      throw new AppError(
        "IG_SCOPE_MISSING",
        `La cuenta no tiene los permisos de respuestas (${missing.join(", ")}): reconéctala con --respuestas`,
        { details: { missing } },
      );
    }
  }
  const saved = await deps.igReplies.setAccountSettings(account.id, {
    repliesEnabled: input.enabled,
    dailyCap,
    leadsEnabled: input.leadsEnabled ?? current.leadsEnabled,
    signature,
  });
  if (saved === null) {
    throw new AppError("ACCOUNT_NOT_FOUND", "No existe la cuenta", { details: { accountId } });
  }
  return saved;
}

/** Los estados que cuentan como «respondido» en la lista de mensajes. */
export const IG_REPLIED_STATUSES: readonly IgMessageStatus[] = ["sent", "outcome_unknown"];
