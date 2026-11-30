import {
  listingDetailResponseSchema,
  listingListResponseSchema,
  listingPublicationsResponseSchema,
  MARKETPLACE_URL_MAX_LENGTH,
  type PublicationView,
  postRecordResponseSchema,
  publicationConfirmResponseSchema,
  publicationEventsResponseSchema,
  publicationOperationResponseSchema,
  publicationPublishResponseSchema,
  publicationResponseSchema,
  publicationRetireResponseSchema,
  publicationSyncResponseSchema,
} from "@agentsales/api/contracts";
import {
  availablePublicationOperations,
  healthReportSchema,
  LANGUAGE_TEXT,
  manualConfirmCommands,
  OPERATION_PLATFORMS,
  PLATFORM_TEXT,
  publicationModeText,
  REMOTE_DELETE_PLATFORMS,
} from "@agentsales/core";
import type { Command } from "commander";
import { z } from "zod";
import { ApiCallError, type ApiClient, unwrap } from "../api-client.js";
import { type CliContext, exitWith, type Terminal } from "../context.js";
import { CliError, guarded, type Io } from "../output.js";
import {
  ofTheName,
  paintPublicationStatus,
  publicationName,
  renderPublicationEvents,
  renderPublications,
  renderRemoteState,
  theName,
} from "./publication-view.js";
import { atOption } from "./schedule.js";
import {
  brokersGoLive,
  fetchBrokers,
  languageOption,
  manualConfirmHint,
  postPlatformOption,
  publicationBrokerId,
  resolveListingId,
  withConfirmation,
} from "./shared.js";

export type PublicationsDeps = Io & Pick<Terminal, "confirm"> & { client: ApiClient };

/** `publications confirm --url-stdin` lee además la entrada estándar. */
export type ConfirmDeps = PublicationsDeps & Pick<Terminal, "stdinIsTty" | "readStdin">;

export type PublicationsOptions = { broker?: string; events?: boolean };

/** El id de una publicación: un uuid, como lo muestra `agentsales publications <propiedad>`. */
function publicationIdOf(id: string): string {
  const trimmed = id.trim();
  if (!z.uuid().safeParse(trimmed).success) {
    throw new CliError(
      "PUBLICATION_ID_INVALID",
      `"${id}" no es el id de una publicación`,
      "Mira los ids con agentsales publications <propiedad>",
    );
  }
  return trimmed;
}

/** Los 409 de descartar y retirar, con qué hacer en la CLI. */
function explained(error: unknown, publicationId: string): unknown {
  if (!(error instanceof ApiCallError)) return error;
  if (error.code === "PUBLICATION_IN_PROGRESS") {
    return new CliError(
      "PUBLICATION_IN_PROGRESS",
      error.apiMessage ?? error.message,
      "Espera a que termine (agentsales publications <propiedad>) y vuelve a intentarlo",
    );
  }
  if (error.code === "INVALID_TRANSITION") {
    return new CliError(
      "INVALID_TRANSITION",
      error.apiMessage ?? error.message,
      "Una publicada se marca como retirada (publications retire); una pendiente se descarta (publications cancel)",
    );
  }
  if (error.code === "MANUAL_CONFIRM_PENDING") {
    return new CliError(
      error.code,
      error.apiMessage ?? error.message,
      manualConfirmHint(error.publicationId ?? publicationId),
    );
  }
  if (error.code === "RETIRE_NOT_SUPPORTED") {
    return new CliError(
      "RETIRE_NOT_SUPPORTED",
      error.apiMessage ?? error.message,
      `Un aviso de Portal se cierra: agentsales publications close ${publicationId}`,
    );
  }
  // F9-T19: con --delete y la cuenta vencida o desconectada, reconectar o borrar a mano.
  if (error.code === "ACCOUNT_NOT_CONNECTED") {
    return new CliError(
      error.code,
      error.apiMessage ?? error.message,
      `Reconecta la cuenta (agentsales accounts) y repite, o bórrala a mano en la red y corre: agentsales publications retire ${publicationId}`,
    );
  }
  // F9.5-T09 (D9): TikTok no tiene cómo borrar por la API; se borra en la app.
  if (error.code === "TIKTOK_DELETE_UNSUPPORTED") {
    return new CliError(
      error.code,
      error.apiMessage ?? error.message,
      `Bórralo a mano en la app de TikTok y corre: agentsales publications retire ${publicationId}`,
    );
  }
  // F9-T19: borrar por la API no se pudo; se borra a mano y se confirma sin --delete.
  if (error.code === "RETIRE_DELETE_UNSUPPORTED" || error.code === "LINKEDIN_DELETE_UNSUPPORTED") {
    return new CliError(
      error.code,
      error.apiMessage ?? error.message,
      `Bórrala a mano en la red y corre: agentsales publications retire ${publicationId}`,
    );
  }
  if (error.code === "PUBLISH_MODE_MISMATCH") {
    return new CliError(
      error.code,
      error.apiMessage ?? error.message,
      `En simulación AgentSales no borra nada en la red: bórrala a mano y corre agentsales publications retire ${publicationId}`,
    );
  }
  return error;
}

async function listingPublications(client: ApiClient, listingId: string) {
  const { publications } = await unwrap(
    client.listings[":id"].publications.$get({ param: { id: listingId } }),
    listingPublicationsResponseSchema,
  );
  return publications;
}

async function printEvents(deps: PublicationsDeps, publications: readonly PublicationView[]) {
  const c = deps.colors;
  for (const publication of publications) {
    const { events } = await unwrap(
      deps.client.publications[":id"].events.$get({ param: { id: publication.id } }),
      publicationEventsResponseSchema,
    );
    deps.print("");
    deps.print(c.bold(`Bitácora de ${publication.id} (${publicationName(publication)})`));
    deps.print(renderPublicationEvents(events, c));
  }
}

/**
 * `agentsales publications [<propiedad>] [--events]` (spec F3 §4.9): las publicaciones de una
 * propiedad (o de todas) con su estado, formato, modo y enlace; `--events` suma la bitácora.
 */
export function runPublications(
  deps: PublicationsDeps,
  ref: string | undefined,
  options: PublicationsOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const brokers = await fetchBrokers(deps.client);
    if (ref !== undefined) {
      const trimmed = ref.trim();
      const listingId = await resolveListingId(deps.client, trimmed, brokers, options.broker);
      const publications = await listingPublications(deps.client, listingId);
      if (publications.length === 0) {
        deps.print(
          c.yellow(`${trimmed} no tiene publicaciones: aprueba su texto con agentsales approve`),
        );
        return 0;
      }
      deps.print(c.bold(`Publicaciones de ${trimmed}`));
      deps.print(renderPublications(publications, c));
      if (options.events) await printEvents(deps, publications);
      return 0;
    }

    const { listings } = await unwrap(
      deps.client.listings.$get({ query: {} }),
      listingListResponseSchema,
    );
    let shown = 0;
    for (const listing of listings) {
      const publications = await listingPublications(deps.client, listing.id);
      if (publications.length === 0) continue;
      const broker = brokers.get(listing.brokerId)?.slug ?? listing.brokerId;
      if (shown > 0) deps.print("");
      deps.print(c.bold(`${listing.externalRef} (${broker})`));
      deps.print(renderPublications(publications, c));
      if (options.events) await printEvents(deps, publications);
      shown += 1;
    }
    if (shown === 0) deps.print(c.yellow("No hay publicaciones todavía"));
    return 0;
  });
}

/** `agentsales publications cancel <id>`: descarta una publicación que no salió. */
export function runCancelPublication(deps: PublicationsDeps, id: string) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const { publication } = await unwrap(
      deps.client.publications[":id"].cancel.$post({ param: { id: publicationId } }),
      publicationResponseSchema,
    ).catch((error: unknown) => {
      throw explained(error, publicationId);
    });
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} ${paintPublicationStatus(publication, c)}`,
    );
    return 0;
  });
}

export type RetireOptions = { yes?: boolean; delete?: boolean };

/**
 * `agentsales publications retire <id> [--yes]` (spec F3 §4.3 y D8, F5 §4.3): Instagram y
 * Marketplace no dejan borrar desde AgentSales, así que una publicada en vivo se borra a mano y
 * aquí se confirma; en simulación no hay nada que borrar. Lee la publicación antes para saber su modo.
 * F9-T19, `--delete`: la borra AgentSales por la API (LinkedIn y, desde F9.5-T09, X, con la cuenta
 * en modo `api` y la API en vivo); pregunta antes (es definitivo) salvo con `--yes`. En TikTok (D9)
 * dice, sin preguntar ni llamar, que se borra a mano en la app.
 */
export function runRetirePublication(
  deps: PublicationsDeps,
  id: string,
  options: RetireOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const { publication: current } = await unwrap(
      deps.client.publications[":id"].$get({ param: { id: publicationId } }),
      publicationResponseSchema,
    );
    // Solo una de Instagram o Marketplace publicada en vivo hay que borrarla a mano; en otro estado
    // (o un aviso de Portal, que se cierra), la API explica por qué no.
    const live =
      !current.dryRun &&
      current.status === "published" &&
      // Los que no se cierran desde AgentSales (Instagram y Marketplace) se borran a mano.
      !OPERATION_PLATFORMS.has(current.platform);
    const platform = PLATFORM_TEXT[current.platform] ?? current.platform;
    const where = current.externalUrl === null ? "" : ` (${current.externalUrl})`;
    // Hoy LinkedIn, X y YouTube (F9.8) borran por la API: en otra red se dice antes de preguntar. TikTok no tiene
    // cómo borrar por la API (D9 de F9.5).
    if (options.delete && current.platform === "tiktok") {
      throw new CliError(
        "TIKTOK_DELETE_UNSUPPORTED",
        "TikTok no deja borrar un video por la API",
        `Bórralo a mano en la app de TikTok y corre: agentsales publications retire ${publicationId}`,
      );
    }
    if (options.delete && !REMOTE_DELETE_PLATFORMS.has(current.platform)) {
      throw new CliError(
        "RETIRE_DELETE_UNSUPPORTED",
        `AgentSales no borra en ${platform}: solo un post de LinkedIn o de X, o un video de YouTube, con la cuenta en modo api`,
        `Bórrala a mano en ${platform} y corre: agentsales publications retire ${publicationId}`,
      );
    }
    if (live && !options.yes) {
      const confirmed = await deps.confirm(
        options.delete
          ? `¿Borrar en ${platform} ${theName(current)}${where}? Es definitivo`
          : `¿Ya borraste a mano en ${platform} ${theName(current)}${where}?`,
      );
      if (!confirmed) {
        deps.printError(
          c.yellow(
            options.delete
              ? "No se borró nada"
              : `No se marcó como retirada: bórrala primero en ${platform} y confirma (o usa --yes)${
                  REMOTE_DELETE_PLATFORMS.has(current.platform)
                    ? "; con la cuenta en modo api, AgentSales la borra con --delete"
                    : ""
                }`,
          ),
        );
        return 1;
      }
    }
    const { publication, listingBackToReady } = await unwrap(
      deps.client.publications[":id"].retire.$post({
        param: { id: publicationId },
        json: options.delete ? { deleteRemote: true } : live ? { removedByHand: true } : {},
      }),
      publicationRetireResponseSchema,
    ).catch((error: unknown) => {
      throw explained(error, publicationId);
    });
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} ${paintPublicationStatus(publication, c)}`,
    );
    if (options.delete) {
      deps.print(
        c.dim(
          live
            ? `  Se borró en ${platform} (o ya no estaba)`
            : "  Era una simulación: no había nada que borrar en la red",
        ),
      );
    }
    if (listingBackToReady) {
      deps.print(c.dim("  Era la última publicada en vivo: la propiedad volvió a lista"));
    }
    return 0;
  });
}

/**
 * `url` es el `--no-url` de commander: `false` si se pasó (confirmar sin enlace, LinkedIn); sin la
 * opción, no llega o es `true`.
 */
export type ConfirmOptions = { urlStdin?: boolean; url?: boolean };

/** Los errores de confirmar y de "no lo publiqué", con qué hacer en la CLI. */
function explainedManual(error: unknown, publicationId: string): unknown {
  if (!(error instanceof ApiCallError)) return error;
  const message = error.apiMessage ?? error.message;
  const commands = manualConfirmCommands(publicationId);
  const hints: Record<string, string> = {
    MARKETPLACE_URL_REQUIRED: `Copia el enlace del aviso desde la barra del navegador y corre: ${commands.confirm}`,
    MARKETPLACE_URL_INVALID: `Copia el enlace desde la barra, con el aviso abierto en Facebook, y corre: ${commands.confirm}`,
    PUBLISHED_URL_REQUIRED: `Copia el enlace de la publicación y corre: ${commands.confirm} (en LinkedIn también puedes confirmar sin enlace: agentsales publications confirm ${publicationId} --no-url)`,
    PUBLICATION_ALREADY_CONFIRMED:
      "Mira el enlace guardado con agentsales publications <propiedad>",
    INVALID_TRANSITION: "Mira su estado con agentsales publications <propiedad>",
  };
  const hint = error.code === undefined ? undefined : hints[error.code];
  if (hint === undefined) return error;
  return new CliError(error.code ?? "API_ERROR", message, hint);
}

/**
 * El enlace pegado por la entrada estándar (`pbpaste | …`): nunca como argumento (quedaría en el
 * historial), y sin mostrar lo recibido si no parece un enlace.
 */
async function urlFromStdin(
  deps: Pick<ConfirmDeps, "stdinIsTty" | "readStdin">,
  pipe: string,
): Promise<string> {
  if (deps.stdinIsTty()) {
    throw new CliError(
      "URL_STDIN_REQUIRED",
      "El enlace va por la entrada estándar, no escrito en la terminal",
      `Copia el enlace y corre: ${pipe}`,
    );
  }
  const url = (await deps.readStdin()).trim();
  if (url === "") {
    throw new CliError("URL_MISSING", "No llegó ningún enlace por la entrada estándar", pipe);
  }
  // Sin mostrar lo recibido: un pegado de otra cosa no se manda a la API.
  if (url.length > MARKETPLACE_URL_MAX_LENGTH || /\s/.test(url)) {
    throw new CliError(
      "URL_INVALID",
      "Lo que llegó por la entrada estándar no parece un enlace (tiene espacios o saltos de línea, o es demasiado largo)",
      "Copia solo el enlace desde la barra del navegador y vuelve a intentarlo",
    );
  }
  return url;
}

/**
 * `pbpaste | agentsales publications confirm <id> --url-stdin` (spec F5 §4.3 y §4.12): "lo
 * publiqué" de una publicación de Marketplace que espera el clic final, o de una red a mano (aviso o post, F9-T06). El enlace del aviso llega
 * por la entrada estándar (nunca como argumento: quedaría en el historial) y no se imprime ni se
 * pone en un error. Sin `--url-stdin` solo sirve en simulación (la API pide el enlace en vivo).
 */
export function runConfirmPublication(deps: ConfirmDeps, id: string, options: ConfirmOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const pipe = manualConfirmCommands(publicationId).confirm;
    const withoutUrl = options.url === false;
    if (withoutUrl && options.urlStdin) {
      throw new CliError(
        "CONFIRM_OPTIONS_CONFLICT",
        "Elige una: --url-stdin (con el enlace) o --no-url (sin enlace)",
        pipe,
      );
    }
    const url = options.urlStdin ? await urlFromStdin(deps, pipe) : undefined;
    const { publication, changed } = await unwrap(
      deps.client.publications[":id"].confirm.$post({
        param: { id: publicationId },
        json: url !== undefined ? { url } : withoutUrl ? { withoutUrl: true } : {},
      }),
      publicationConfirmResponseSchema,
    ).catch((error: unknown) => {
      throw explainedManual(error, publicationId);
    });
    deps.print(
      changed
        ? `${c.green("✓")} ${publicationName(publication)} ${paintPublicationStatus(publication, c)} (${publicationModeText(publication.dryRun)})`
        : `${c.green("✓")} Ya estaba confirmada con ese enlace: sin cambios`,
    );
    if (publication.dryRun) {
      deps.print(c.dim("  Simulación: no se publicó nada en Facebook"));
    } else if (withoutUrl) {
      deps.print(
        c.dim(
          "  Confirmada a mano, sin enlace: no se podrá abrir desde Seguimiento (queda anotada)",
        ),
      );
    }
    return 0;
  });
}

export type RecordOptions = {
  platform?: string;
  language?: string;
  urlStdin?: boolean;
  at?: string;
};

/**
 * `pbpaste | agentsales publications record <id_post> --platform x --language es --url-stdin
 * [--at "AAAA-MM-DD HH:MM"]`: el texto del post ya está en la red (se publicó fuera de AgentSales o
 * antes). Crea la publicación real con su enlace (nunca como argumento ni impreso) y deja superada,
 * sin borrarla, la simulada que hubiera. `--at` en hora de Chile; sin él, ahora.
 */
export function runRecordPublication(deps: ConfirmDeps, id: string, options: RecordOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const postId = id.trim();
    if (!z.uuid().safeParse(postId).success) {
      throw new CliError(
        "POST_ID_INVALID",
        `"${id}" no es el id de un post`,
        "Mira los ids con agentsales post list",
      );
    }
    if (options.platform === undefined || options.language === undefined) {
      throw new CliError("RECORD_OPTIONS_REQUIRED", "Faltan --platform y --language del texto");
    }
    const pipe = `pbpaste | agentsales publications record ${postId} --platform ${options.platform} --language ${options.language} --url-stdin`;
    if (!options.urlStdin) {
      throw new CliError("URL_STDIN_REQUIRED", "El enlace del post va con --url-stdin", pipe);
    }
    const platform = postPlatformOption(options.platform);
    const language = languageOption(options.language);
    const publishedAt = options.at === undefined ? undefined : atOption(options.at);
    const url = await urlFromStdin(deps, pipe);
    const { publication, superseded } = await unwrap(
      deps.client.posts[":id"].record.$post({
        param: { id: postId },
        json: {
          platform,
          language,
          url,
          ...(publishedAt === undefined ? {} : { publishedAt: publishedAt.toISOString() }),
        },
      }),
      postRecordResponseSchema,
    );
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} registrada como publicada (${publicationModeText(publication.dryRun)})`,
    );
    for (const old of superseded) {
      deps.print(c.dim(`  Quedó superada (sin borrar): ${old.id} (${old.status})`));
    }
    return 0;
  });
}

/**
 * `agentsales publications not-published <id>` (spec F5 §4.3 y D14): "no lo publiqué" de una de
 * Marketplace que espera el clic final. Queda fallida (no se deshace): se reintenta (abre un
 * formulario nuevo) o se descarta.
 */
export function runNotPublished(deps: PublicationsDeps, id: string) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const { publication } = await unwrap(
      deps.client.publications[":id"]["not-published"].$post({ param: { id: publicationId } }),
      publicationResponseSchema,
    ).catch((error: unknown) => {
      throw explainedManual(error, publicationId);
    });
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} ${paintPublicationStatus(publication, c)}: anotado que no se publicó`,
    );
    deps.printError(
      c.dim(
        publication.postId === null
          ? `→ Reintenta (abre un formulario nuevo) con agentsales publish <propiedad> --platform marketplace, o descártala con agentsales publications cancel ${publication.id}`
          : `→ Reintenta (deja el texto listo otra vez) con agentsales publications retry ${publication.id}, o descártala con agentsales publications cancel ${publication.id}`,
      ),
    );
    return 0;
  });
}

export type ResolveOptions = { published?: boolean; notPublished?: boolean; urlStdin?: boolean };

/** Dónde se mira una publicación: su post o su propiedad. */
const lookAt = (publication: Pick<PublicationView, "postId" | "listingId">) =>
  publication.postId !== null
    ? `agentsales post show ${publication.postId}`
    : `agentsales publications ${publication.listingId ?? "<propiedad>"}`;

// `resolve` y `retry` sobre una publicación de un post no revisan `posts.manage` (la API solo pasa
// por `ownedBy`: lo ajeno es 404, como `confirm` y `not-published`). Hoy da igual, porque el
// administrador y el corredor tienen ese permiso; si un rol lo pierde, la revisión va en las rutas
// de `/publications/:id/*` (o en core), no aquí.

/**
 * `agentsales publications resolve <id> --published [--url-stdin] | --not-published` (ADR-0029
 * punto 8, F9-T12): una publicación con resultado dudoso (`outcome_unknown`; el envío se cortó y no
 * se sabe si salió) la resuelve el operador después de mirar la red: salió (con el enlace, si lo
 * tiene, por la entrada estándar) o no salió (queda fallida, para reintentar o descartar). Vale
 * para un aviso o un post.
 */
export function runResolvePublication(deps: ConfirmDeps, id: string, options: ResolveOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    if (Boolean(options.published) === Boolean(options.notPublished)) {
      throw new CliError(
        "RESOLVE_OUTCOME_REQUIRED",
        "Di si salió con --published o si no salió con --not-published (una de las dos)",
        "Mira la red antes de decidir: si la ves publicada, es --published",
      );
    }
    if (options.urlStdin && options.notPublished) {
      throw new CliError("RESOLVE_OUTCOME_INVALID", "--url-stdin va solo con --published");
    }
    const pipe = `pbpaste | agentsales publications resolve ${publicationId} --published --url-stdin`;
    const url = options.urlStdin ? await urlFromStdin(deps, pipe) : undefined;
    const outcome = options.published ? ("published" as const) : ("not_published" as const);
    const { publication, changed } = await unwrap(
      deps.client.publications[":id"].resolve.$post({
        param: { id: publicationId },
        json: { outcome, ...(url === undefined ? {} : { url }) },
      }),
      publicationConfirmResponseSchema,
    ).catch((error: unknown) => {
      throw explainedResolve(error, pipe);
    });
    const name = `${publicationName(publication)} (${LANGUAGE_TEXT[publication.language] ?? publication.language})`;
    if (!changed) {
      deps.print(`${c.green("✓")} ${name} ya estaba así: sin cambios`);
      return 0;
    }
    if (outcome === "published") {
      deps.print(
        `${c.green("✓")} ${name} ${paintPublicationStatus(publication, c)} (${publicationModeText(publication.dryRun)})`,
      );
      if (publication.dryRun) deps.print(c.dim("  Simulación: el enlace no se guarda"));
    } else {
      deps.print(
        `${c.green("✓")} ${name} ${paintPublicationStatus(publication, c)}: anotado que no salió`,
      );
      deps.printError(
        c.dim(
          `→ Reintenta con agentsales publications retry ${publication.id}, o descártala con agentsales publications cancel ${publication.id}`,
        ),
      );
    }
    return 0;
  });
}

/** Los errores de resolver, con qué hacer (`pipe`: el comando con el enlace por la entrada estándar). */
export function explainedResolve(error: unknown, pipe: string): unknown {
  if (!(error instanceof ApiCallError)) return error;
  const hints: Record<string, string> = {
    // Portal en vivo (F9.5-T04a): sin el enlace o el número del aviso no se sabe qué ítem es.
    PUBLISHED_URL_REQUIRED: `Copia el enlace del aviso en Portal Inmobiliario o Mercado Libre (o su número, que empieza con MLC) y corre: ${pipe}`,
    PORTAL_ITEM_IN_USE:
      "Ese es el aviso de otra publicación (por ejemplo, el anterior a republicar): busca en Mercado Libre el que salió ahora y pega ese",
    INVALID_TRANSITION:
      "Solo se resuelve una publicación que no se sabe si salió: mira su estado (agentsales agenda)",
    PUBLICATION_ALREADY_CONFIRMED:
      "Ya se marcó publicada con otro enlace: mira su estado (agentsales agenda)",
    PUBLISHED_URL_INVALID:
      "Copia el enlace de la publicación desde la barra del navegador (empieza con https://); en Portal también vale el número del aviso (MLC…)",
  };
  const hint = error.code === undefined ? undefined : hints[error.code];
  if (hint === undefined) return error;
  return new CliError(error.code ?? "API_ERROR", error.apiMessage ?? error.message, hint);
}

export type RetryOptions = { yes?: boolean };

/**
 * `agentsales publications retry <id> [--yes]` (F9-T12): publica ya, o reintenta, una publicación
 * por su id (aviso o post): una aprobada, programada (la adelanta) o fallida pasa a publicándose y
 * se encola; una que ya estaba en curso se vuelve a encolar. En vivo pregunta antes (salvo `--yes`).
 * No espera el resultado: se mira en el post o la propiedad.
 */
export function runRetryPublication(
  deps: PublicationsDeps,
  id: string,
  options: RetryOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const { publication: current } = await unwrap(
      deps.client.publications[":id"].$get({ param: { id: publicationId } }),
      publicationResponseSchema,
    );
    const { publishMode } = await unwrap(deps.client.health.$get(), healthReportSchema);
    // Solo si la marca de la publicación está en vivo (F9.5-T22, ADR-0036); si no se sabe, pregunta.
    const live =
      publishMode === "live" &&
      (await brokersGoLive(deps.client, [await publicationBrokerId(deps.client, current)]));
    if (live && !options.yes) {
      const confirmed = await deps.confirm(
        `La API está en vivo (PUBLISH_MODE=live) y la marca también: ¿publicar de verdad ${theName(current)}?`,
      );
      if (!confirmed) {
        deps.printError(c.yellow("No se publicó nada: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const { publication, requeued } = await unwrap(
      deps.client.publications[":id"].publish.$post({ param: { id: publicationId } }),
      publicationPublishResponseSchema,
    ).catch((error: unknown) => {
      throw explainedRetry(error, current);
    });
    deps.print(
      requeued
        ? `${c.green("✓")} ${publicationName(publication)} ya estaba en curso: se volvió a encolar`
        : `${c.green("✓")} ${publicationName(publication)} ${paintPublicationStatus(publication, c)} (${publicationModeText(publication.dryRun)})`,
    );
    deps.printError(c.dim(`→ Mira el resultado en un momento con ${lookAt(publication)}`));
    return 0;
  });
}

/** Los errores de publicar o reintentar una por su id, con qué hacer. */
function explainedRetry(error: unknown, publication: PublicationView): unknown {
  if (!(error instanceof ApiCallError)) return error;
  const id = publication.id;
  const hints: Record<string, string> = {
    OUTCOME_UNKNOWN_PENDING: `No se sabe si salió: mira la red y dilo con agentsales publications resolve ${id} --published|--not-published`,
    MANUAL_CONFIRM_PENDING: manualConfirmHint(error.publicationId ?? id),
    NOTHING_TO_PUBLISH: `Ya está publicada: mírala con ${lookAt(publication)}`,
    INVALID_TRANSITION: `Se descartó o se retiró: mira su estado con ${lookAt(publication)}`,
    CONTENT_NOT_APPROVED:
      publication.postId === null
        ? "Aprueba el texto con agentsales approve <propiedad>"
        : `Aprueba el texto con agentsales post approve ${publication.postId}`,
    ACCOUNT_NOT_CONNECTED: "Conecta la cuenta de la red: agentsales accounts",
    PUBLISH_MODE_LOCKED:
      "Ya empezó en vivo y no se reintenta en simulación: descártala con agentsales publications cancel <id>, o reinicia la API en vivo si lo decides tú",
    POST_NOT_READY: `Mira el post con ${lookAt(publication)}: uno archivado ya no se publica`,
    CONTENT_RUN_ACTIVE: `Espera a que terminen los textos (${lookAt(publication)})`,
  };
  const hint = error.code === undefined ? undefined : hints[error.code];
  if (hint === undefined) return error;
  return new CliError(error.code ?? "API_ERROR", error.apiMessage ?? error.message, hint);
}

/** Pausar, reactivar y cerrar un aviso de Portal (spec F4 §4.9): síncronos en la API. */
export type PublicationOperation = "pause" | "resume" | "close";

const OPERATION_TEXT: Readonly<Record<PublicationOperation, { noun: string; done: string }>> = {
  pause: { noun: "La pausa", done: "pausado" },
  resume: { noun: "La reactivación", done: "reactivado" },
  close: { noun: "El cierre", done: "cerrado" },
};

/**
 * La publicación (su modo, estado y nombre) y cómo nombrar su propiedad en las sugerencias: el
 * `id_propiedad` del Excel o, si no se puede leer, el id del aviso (que `publications` también acepta).
 */
async function loadTarget(client: ApiClient, publicationId: string) {
  const { publication } = await unwrap(
    client.publications[":id"].$get({ param: { id: publicationId } }),
    publicationResponseSchema,
  );
  const { listingId } = publication;
  // Una publicación de un post (F9-T06) no tiene propiedad: se nombra por su post.
  const ref =
    listingId === null
      ? (publication.postId ?? publication.id)
      : await unwrap(
          client.listings[":id"].$get({ param: { id: listingId } }),
          listingDetailResponseSchema,
        ).then(
          (detail) => detail.listing.externalRef,
          () => listingId,
        );
  return { publication, ref };
}

/**
 * ¿Se cortó el pedido después de salir? Un tope vencido (`TIMEOUT`, también a mitad de la respuesta)
 * o una conexión cortada sin respuesta: la API pudo haberlo recibido y seguir hasta su tope. Solo
 * `ECONNREFUSED` asegura que no llegó.
 */
const possiblyReceived = (error: ApiCallError) =>
  error.code === "TIMEOUT" || (error.status === undefined && error.code !== "ECONNREFUSED");

/**
 * Los errores de pausar, reactivar, cerrar y actualizar, con qué hacer en la CLI. Si el pedido se
 * cortó después de salir, el cambio pudo aplicarse en Mercado Libre (la API sigue hasta su tope): no
 * se reintenta solo, se dice cómo revisarlo (spec F4-T20). Pedir la lectura (`sync`) no cambia nada
 * allá: solo pudo quedar en cola, y repetirla no duplica nada (la cola es `exclusive`).
 */
function explainedOperation(
  error: unknown,
  target: { publication: PublicationView; ref: string },
  operation: PublicationOperation | "sync",
): unknown {
  if (!(error instanceof ApiCallError)) return error;
  const { publication, ref } = target;
  const look = `agentsales publications ${ref}`;
  const sync = `agentsales publications sync ${publication.id}`;
  if (possiblyReceived(error)) {
    if (operation === "sync") {
      return new CliError(
        "OPERATION_UNCONFIRMED",
        `No se supo si la lectura quedó pedida (${error.message})`,
        `Mira el estado en un momento con ${look}, o repite ${sync}`,
      );
    }
    return new CliError(
      "OPERATION_UNCONFIRMED",
      `${OPERATION_TEXT[operation].noun} pudo haberse aplicado${publication.dryRun ? "" : " en Mercado Libre"}, pero la API no confirmó (${error.message})`,
      publication.dryRun
        ? `No lo repitas todavía: mira el estado con ${look}`
        : `No lo repitas todavía: mira el estado con ${look}, o pide leerlo de Mercado Libre con ${sync}`,
    );
  }
  const message = error.apiMessage ?? error.message;
  const hints: Record<string, string> = {
    INVALID_TRANSITION: `Mira su estado con ${look}`,
    PUBLICATION_NOT_PUBLISHED: `Mira su estado con ${look}`,
    PUBLICATION_IN_PROGRESS: `Espera a que termine (${look}) y vuelve a intentarlo`,
    OPERATION_NOT_SUPPORTED:
      "Una de Instagram se marca como retirada: agentsales publications retire <id>",
    // F9.5-T22 (ADR-0036): con el servidor en vivo, la causa es la marca apagada.
    PUBLISH_MODE_MISMATCH: `Está publicada en vivo. Si la marca está apagada: enciéndela (agentsales brokers live <slug> on --confirm <slug>, si lo decides tú), o ciérrala a mano en Mercado Libre y corre ${sync}. Si el servidor está en simulación: arráncalo en vivo (PUBLISH_MODE=live) si lo decides tú`,
    CLOSE_NOT_CONFIRMED: "Confirma en la terminal o usa --yes",
    ML_ABORTED: `En un momento, mira el estado con ${look}`,
    ML_CONFLICT: `En un momento, mira el estado con ${look}`,
    ML_UNAVAILABLE: `Mercado Libre no responde: mira el estado en un momento con ${look}`,
    ML_AUTH_INVALID:
      "Reconecta la cuenta: agentsales accounts connect mercadolibre --broker <slug>",
    ACCOUNT_NOT_CONNECTED:
      "Conecta la cuenta: agentsales accounts connect mercadolibre --broker <slug>",
    PUBLISHER_NOT_CONFIGURED:
      "Revisa ML_APP_ID y ML_CLIENT_SECRET en .env con agentsales doctor y reinicia pnpm dev",
  };
  const hint = error.code === undefined ? undefined : hints[error.code];
  if (hint === undefined) return error;
  return new CliError(error.code ?? "API_ERROR", message, hint);
}

export type OperationOptions = { yes?: boolean };

/**
 * `agentsales publications pause|resume|close <id> [--yes]` (spec F4 §4.9 y §4.12): pausa, reactiva
 * o cierra un aviso de Portal y muestra su estado en Mercado Libre. Cerrar una en vivo pregunta
 * antes (es irreversible: volver a publicar crea otro aviso y gasta otro cupo), salvo `--yes`; en
 * simulación no pregunta. Lee la publicación antes para saber su modo.
 */
export function runPublicationOperation(
  deps: PublicationsDeps,
  operation: PublicationOperation,
  id: string,
  options: OperationOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const target = await loadTarget(deps.client, publicationIdOf(id));
    const { publication: current } = target;
    const text = OPERATION_TEXT[operation];
    // Solo un aviso de Portal en vivo, publicado o pausado (core): en otro caso la API explica.
    const confirmClose =
      operation === "close" && availablePublicationOperations(current).closeNeedsConfirmation;
    if (confirmClose && !options.yes) {
      const where = current.externalUrl === null ? "" : ` (${current.externalUrl})`;
      const confirmed = await deps.confirm(
        `¿Cerrar de verdad ${theName(current)}${where}? Es irreversible: volver a publicar crea un aviso nuevo y usa otro cupo`,
      );
      if (!confirmed) {
        deps.printError(c.yellow("No se cerró: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const param = { param: { id: current.id } };
    const request =
      operation === "pause"
        ? deps.client.publications[":id"].pause.$post(param)
        : operation === "resume"
          ? deps.client.publications[":id"].resume.$post(param)
          : deps.client.publications[":id"].close.$post({
              ...param,
              json: confirmClose ? { confirmed: true } : {},
            });
    const { publication, listingBackToReady } = await unwrap(
      request,
      publicationOperationResponseSchema,
    ).catch((error: unknown) => {
      throw explainedOperation(error, target, operation);
    });
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} ${text.done}: ${paintPublicationStatus(publication, c)} (${publicationModeText(publication.dryRun)})`,
    );
    for (const line of renderRemoteState(publication, c)) deps.print(`  ${line}`);
    if (listingBackToReady) {
      deps.print(c.dim("  Era la última publicada en vivo: la propiedad volvió a lista"));
    }
    if (publication.dryRun) {
      deps.print(c.dim("  Simulación: no se cambió nada en Mercado Libre"));
    }
    return 0;
  });
}

/**
 * `agentsales publications sync <id>` (spec F4 §4.9): pide al worker leer el estado del aviso en
 * Mercado Libre. No espera la lectura: dice si quedó pedida o si ya había una programada.
 */
export function runSyncPublication(deps: PublicationsDeps, id: string) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const target = await loadTarget(deps.client, publicationIdOf(id));
    const { queued } = await unwrap(
      deps.client.publications[":id"].sync.$post({ param: { id: target.publication.id } }),
      publicationSyncResponseSchema,
    ).catch((error: unknown) => {
      throw explainedOperation(error, target, "sync");
    });
    deps.print(
      queued
        ? `${c.green("✓")} Se pidió leer el estado ${ofTheName(target.publication)} en Mercado Libre`
        : `${c.green("✓")} Ya hay una lectura programada ${ofTheName(target.publication)} en Mercado Libre`,
    );
    deps.printError(
      c.dim(
        `→ Mira el resultado en un momento con agentsales publications ${target.ref} (el worker tiene que estar corriendo: pnpm dev)`,
      ),
    );
    return 0;
  });
}

/**
 * `agentsales publications update <id>` (spec F6 §4.7, ADR-0020): manda a Portal el precio, los
 * atributos o el texto nuevos de un aviso publicado. En vivo pregunta (un cambio de precio puede
 * hacer que Mercado Libre lo revise); `--yes` no pregunta.
 */
export function runUpdatePublication(
  deps: PublicationsDeps,
  id: string,
  options: OperationOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const result = await withConfirmation(deps, {
      yes: options.yes ?? false,
      codes: ["UPDATE_NOT_CONFIRMED"],
      call: (confirmed) =>
        unwrap(
          deps.client.publications[":id"].update.$post({
            param: { id: publicationId },
            json: confirmed ? { confirmed } : {},
          }),
          publicationResponseSchema,
        ),
    });
    if (result === null) return 1;
    const { publication } = result;
    deps.print(
      `${c.green("✓")} ${publicationName(publication)} actualizado (${publicationModeText(publication.dryRun)})`,
    );
    for (const line of renderRemoteState(publication, c)) deps.print(`  ${line}`);
    if (publication.dryRun) deps.print(c.dim("  Simulación: no se cambió nada en Mercado Libre"));
    return 0;
  });
}

/**
 * `agentsales publications relist <id>` (spec F6 §4.7): republica un aviso de Portal vencido o
 * cerrado (una publicación nueva que recuerda la anterior; el worker la publica). En vivo pregunta
 * (usa un cupo del paquete); `--yes` no pregunta.
 */
export function runRelistPublication(
  deps: PublicationsDeps,
  id: string,
  options: OperationOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const publicationId = publicationIdOf(id);
    const result = await withConfirmation(deps, {
      yes: options.yes ?? false,
      codes: ["RELIST_NOT_CONFIRMED"],
      call: (confirmed) =>
        unwrap(
          deps.client.publications[":id"].relist.$post({
            param: { id: publicationId },
            json: confirmed ? { confirmed } : {},
          }),
          publicationResponseSchema,
        ),
    });
    if (result === null) return 1;
    const { publication } = result;
    deps.print(
      `${c.green("✓")} Republicación pedida: ${publicationName(publication)} ${publication.id} (${publicationModeText(publication.dryRun)})`,
    );
    deps.print(c.dim(`  Sigue el avance con agentsales publications ${publication.listingId}`));
    return 0;
  });
}

export function register(program: Command, ctx: CliContext): void {
  const deps = (): ConfirmDeps => ({ ...ctx, client: ctx.api() });
  const publications = program
    .command("publications")
    .description("Publicaciones de una propiedad (o de todas): estado, formato, modo y enlace")
    .argument("[propiedad]", "id_propiedad del Excel, o el id del aviso")
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--events", "muestra también la bitácora de cada publicación")
    .action((ref: string | undefined, options: PublicationsOptions) =>
      exitWith(() => runPublications(deps(), ref, options)),
    );
  publications
    .command("cancel")
    .description("Descarta una publicación que no salió (el texto sigue aprobado)")
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .action((id: string) => exitWith(() => runCancelPublication(deps(), id)));
  publications
    .command("retire")
    .description(
      "Marca como retirada una publicación (en vivo, después de borrarla a mano en la red; un post de LinkedIn o X, o un video de YouTube, en modo api lo borra AgentSales con --delete)",
    )
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .option(
      "--delete",
      "LinkedIn, X o YouTube con la cuenta en modo api: AgentSales borra el post en la red (solo en vivo; pregunta antes; TikTok se borra a mano en la app)",
    )
    .option("--yes", "no pregunta (si ya la borraste a mano, o antes de borrar con --delete)")
    .action((id: string, options: RetireOptions) =>
      exitWith(() => runRetirePublication(deps(), id, options)),
    );
  publications
    .command("confirm")
    .description(
      "Marketplace o una red a mano: lo publicaste (pega el enlace: pbpaste | … --url-stdin; no se imprime; LinkedIn también --no-url)",
    )
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .option("--url-stdin", "lee el enlace del aviso desde la entrada estándar (pbpaste | …)")
    .option(
      "--no-url",
      "LinkedIn: confirma sin enlace (sin él no se abre el post desde Seguimiento)",
    )
    .action((id: string, options: ConfirmOptions) =>
      exitWith(() => runConfirmPublication(deps(), id, options)),
    );
  publications
    .command("record")
    .description(
      "Un post que ya está en la red (publicado fuera de AgentSales o antes): lo registra con su enlace (pbpaste | … --url-stdin; no se imprime)",
    )
    .argument("<id>", "id del post (agentsales post list)")
    .option(
      "--platform <red>",
      "la red del texto (x, linkedin, instagram, discord, tiktok, youtube)",
    )
    .option("--language <es|en>", "el idioma del texto")
    .option("--url-stdin", "lee el enlace del post desde la entrada estándar (pbpaste | …)")
    .option("--at <hora>", 'cuándo salió, hora de Chile: "AAAA-MM-DD HH:MM" (sin él, ahora)')
    .action((id: string, options: RecordOptions) =>
      exitWith(() => runRecordPublication(deps(), id, options)),
    );
  publications
    .command("not-published")
    .description(
      "Marketplace o una red a mano: no lo publicaste (queda fallida, para reintentar o descartar)",
    )
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .action((id: string) => exitWith(() => runNotPublished(deps(), id)));
  publications
    .command("resolve")
    .description(
      "Una publicación que no se sabe si salió: salió (--published, con el enlace: pbpaste | … --url-stdin) o no (--not-published)",
    )
    .argument("<id>", "id de la publicación (agentsales agenda)")
    .option("--published", "salió: la ves publicada en la red")
    .option("--not-published", "no salió: queda fallida, para reintentar o descartar")
    .option("--url-stdin", "con --published, lee el enlace desde la entrada estándar (pbpaste | …)")
    .action((id: string, options: ResolveOptions) =>
      exitWith(() => runResolvePublication(deps(), id, options)),
    );
  publications
    .command("retry")
    .description(
      "Publica ya o reintenta una publicación por su id, de una propiedad o un post (en vivo pide confirmación)",
    )
    .argument("<id>", "id de la publicación (agentsales agenda, post show)")
    .option("--yes", "no pide confirmación con la API en vivo")
    .action((id: string, options: RetryOptions) =>
      exitWith(() => runRetryPublication(deps(), id, options)),
    );
  publications
    .command("pause")
    .description("Pausa un aviso de Portal en Mercado Libre")
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .action((id: string) => exitWith(() => runPublicationOperation(deps(), "pause", id)));
  publications
    .command("resume")
    .description("Reactiva un aviso de Portal pausado")
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .action((id: string) => exitWith(() => runPublicationOperation(deps(), "resume", id)));
  publications
    .command("close")
    .description("Cierra un aviso de Portal (irreversible; en vivo pide confirmación)")
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .option("--yes", "no pide confirmación para cerrar en vivo")
    .action((id: string, options: OperationOptions) =>
      exitWith(() => runPublicationOperation(deps(), "close", id, options)),
    );
  publications
    .command("update")
    .description(
      "Portal: manda al aviso publicado el precio o los atributos nuevos de la planilla, o el texto nuevo aprobado (en vivo pide confirmación)",
    )
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .option("--yes", "no pide confirmación en vivo")
    .action((id: string, options: OperationOptions) =>
      exitWith(() => runUpdatePublication(deps(), id, options)),
    );
  publications
    .command("relist")
    .description(
      "Portal: republica un aviso vencido o cerrado (en vivo pide confirmación: usa un cupo del paquete)",
    )
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .option("--yes", "no pide confirmación en vivo")
    .action((id: string, options: OperationOptions) =>
      exitWith(() => runRelistPublication(deps(), id, options)),
    );
  publications
    .command("sync")
    .description("Pide leer el estado de un aviso de Portal en Mercado Libre")
    .argument("<id>", "id de la publicación (agentsales publications <propiedad>)")
    .action((id: string) => exitWith(() => runSyncPublication(deps(), id)));
}
