import {
  type ListingDetailResponse,
  type ListingPageBody,
  type ListingPageResponse,
  listingDetailResponseSchema,
  listingPageResponseSchema,
  listingResponseSchema,
  listingStatusResponseSchema,
} from "@agentsales/api/contracts";
import {
  type Broker,
  type CloseReason,
  describeAttributes,
  formatListingPrice,
  LISTING_STATUS_TEXT,
  type ListingAction,
  MUSIC_TRACK_IDS,
  musicTrackText,
  OPERATION_TEXT,
  PUBLICATION_STATUS_TEXT,
} from "@agentsales/core";
import type { Command } from "commander";
import { type ApiClient, unwrap } from "../api-client.js";
import { type CliContext, exitWith, type Terminal } from "../context.js";
import { CliError, formatBytes, guarded, type Io } from "../output.js";
import { registerListingKeyword } from "./instagram.js";
import { type ListingTourOptions, runListingTour } from "./listing-tour.js";
import { publicationName } from "./publication-view.js";
import {
  fetchBrokers,
  NO_MUSIC_WORD,
  parseMusicTrack,
  resolveListingId,
  withConfirmation,
} from "./shared.js";

export type ListingDeps = Io & { client: ApiClient };

export type ListingOptions = { broker?: string; json?: boolean };

export function renderListingDetail(
  { listing, media, fields }: ListingDetailResponse,
  brokers: Map<string, Broker>,
  c: Io["colors"],
): string {
  const title = [
    listing.externalRef,
    [
      listing.propertyType ?? "Propiedad",
      listing.operation === null
        ? null
        : `en ${(OPERATION_TEXT[listing.operation] ?? listing.operation).toLowerCase()}`,
    ]
      .filter(Boolean)
      .join(" "),
    listing.comuna,
  ]
    .filter(Boolean)
    .join(" · ");
  const address = [listing.address, listing.unitNumber, listing.comuna, listing.region]
    .filter(Boolean)
    .join(", ");
  const lines = [
    c.bold(title),
    `  Estado: ${LISTING_STATUS_TEXT[listing.status] ?? listing.status} (${listing.status}) · Corredor: ${brokers.get(listing.brokerId)?.slug ?? "—"}`,
    `  Precio: ${formatListingPrice(listing)}`,
    `  Dirección: ${address || "—"}${
      listing.showExactAddress ? "" : c.dim(" (no se publica la dirección exacta)")
    }`,
  ];
  lines.push(`  Música del reel: ${musicTrackText(listing.musicTrackId)}`);
  if (listing.highlights) lines.push(`  Destacados: ${listing.highlights}`);
  if (listing.internalNotes) {
    lines.push(`  Notas internas ${c.dim("(no se publican)")}: ${listing.internalNotes}`);
  }
  lines.push(`  id: ${listing.id}`);

  const attributes = describeAttributes(listing.attributes, fields).map(
    ({ label, value, extra }) => `  ${label}${extra ? " (columna extra)" : ""}: ${value}`,
  );
  if (attributes.length > 0) lines.push("", c.bold("Atributos"), ...attributes);

  lines.push("", c.bold(`Medios (${media.length})`));
  if (media.length === 0) {
    lines.push(`  ${c.yellow("Sin fotos ni videos")}`);
  }
  for (const [index, item] of media.entries()) {
    const kind = item.kind === "image" ? "foto " : "video";
    const cover = item.isCover ? `  ${c.green("portada")}` : "";
    lines.push(`  ${index + 1}. ${kind}  ${item.mime}  ${formatBytes(item.bytes)}${cover}`);
  }
  return lines.join("\n");
}

/** `agentsales listing <id_propiedad|id> [--broker <slug>] [--json]`: el detalle de un aviso. */
export function runListing(deps: ListingDeps, ref: string, options: ListingOptions = {}) {
  return guarded(deps, async () => {
    const brokers = await fetchBrokers(deps.client);
    // Copiado de una tabla o de un mensaje, el código puede traer espacios alrededor.
    const id = await resolveListingId(deps.client, ref.trim(), brokers, options.broker);
    const detail = await unwrap(
      deps.client.listings[":id"].$get({ param: { id } }),
      listingDetailResponseSchema,
    );
    deps.print(
      options.json
        ? JSON.stringify(detail, null, 2)
        : renderListingDetail(detail, brokers, deps.colors),
    );
    return 0;
  });
}

/** Los motivos de cierre en español (`--reason`), como los dice el operador. */
export const CLOSE_REASON_OPTIONS: Readonly<Record<string, CloseReason>> = {
  vendida: "sold",
  arrendada: "rented",
  retirada: "withdrawn",
};

const ACTION_DONE: Readonly<Record<ListingAction, string>> = {
  ready: "quedó lista",
  pause: "quedó pausada",
  resume: "se reanudó",
  close: "quedó cerrada",
  reopen: "se reabrió",
  archive: "quedó archivada",
};

export type ListingActionDeps = ListingDeps & Pick<Terminal, "confirm">;
export type ListingActionOptions = { broker?: string; reason?: string; yes?: boolean };

/**
 * `agentsales listing ready|pause|resume|reopen|archive <propiedad>` y `listing close <propiedad>
 * --reason vendida|arrendada|retirada` (spec F6 §4.8): la propiedad manda sobre sus publicaciones.
 * Lo que pide confirmación (cerrar; pausar o archivar si cambian algo) se pregunta con el motivo de
 * la API (`--yes` no pregunta). Muestra qué cambió y las tareas a mano, con el comando de cada una.
 */
export function runListingAction(
  deps: ListingActionDeps,
  action: ListingAction,
  ref: string,
  options: ListingActionOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    let reason: CloseReason | undefined;
    if (action === "close") {
      reason =
        options.reason === undefined
          ? undefined
          : CLOSE_REASON_OPTIONS[options.reason.trim().toLowerCase()];
      if (reason === undefined) {
        throw new CliError(
          "CLOSE_REASON_REQUIRED",
          `Di por qué se cierra: --reason ${Object.keys(CLOSE_REASON_OPTIONS).join(", ")}`,
        );
      }
    }
    const brokers = await fetchBrokers(deps.client);
    const id = await resolveListingId(deps.client, ref.trim(), brokers, options.broker);
    const result = await withConfirmation(deps, {
      yes: options.yes ?? false,
      codes: ["LISTING_ACTION_NOT_CONFIRMED"],
      call: (confirmed) =>
        unwrap(
          deps.client.listings[":id"].status.$post({
            param: { id },
            json: {
              action,
              ...(reason === undefined ? {} : { reason }),
              ...(confirmed ? { confirmed } : {}),
            },
          }),
          listingStatusResponseSchema,
        ),
    });
    if (result === null) return 1;
    const { listing, changed, manualTasks } = result;
    deps.print(
      `${c.green("✓")} ${listing.externalRef} ${ACTION_DONE[action]}: ${LISTING_STATUS_TEXT[listing.status] ?? listing.status}`,
    );
    for (const publication of changed) {
      deps.print(
        `  ${publicationName(publication)}: ${PUBLICATION_STATUS_TEXT[publication.status] ?? publication.status}`,
      );
    }
    if (manualTasks.length > 0) {
      deps.print(c.yellow("Tareas a mano (bórralas en la plataforma y márcalas retiradas):"));
      for (const publication of manualTasks) {
        deps.print(
          `  ${publicationName(publication)}${publication.externalUrl === null ? "" : ` ${publication.externalUrl}`}`,
        );
        deps.print(c.dim(`    agentsales publications retire ${publication.id}`));
      }
    }
    return 0;
  });
}

/**
 * `agentsales listing music <propiedad> <pista|ninguna>` (F9.5-T19): la música del reel. No rehace
 * el reel: lo hace la siguiente preparación, que la CLI sugiere (`prepare --no-texts`).
 */
export function runListingMusic(
  deps: ListingDeps,
  ref: string,
  value: string,
  options: { broker?: string } = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const musicTrackId = parseMusicTrack(value);
    const brokers = await fetchBrokers(deps.client);
    const id = await resolveListingId(deps.client, ref.trim(), brokers, options.broker);
    const { listing } = await unwrap(
      deps.client.listings[":id"].$patch({ param: { id }, json: { musicTrackId } }),
      listingResponseSchema,
    );
    deps.print(
      `${c.green("✓")} ${listing.externalRef}: música del reel → ${musicTrackText(listing.musicTrackId)}`,
    );
    deps.print(
      c.dim(`  Para rehacer el reel: agentsales prepare ${listing.externalRef} --no-texts`),
    );
    return 0;
  });
}

export type ListingPageOptions = {
  broker?: string;
  slug?: string;
  tourUrl?: string;
  aerial?: string;
  approxArea?: string;
  allowNoContact?: boolean;
  yes?: boolean;
  json?: boolean;
};

/** Quitar un extra de la página: `--tour-url ninguno`, `--aerial ninguno`, `--approx-area ninguna`. */
const NONE_WORDS: ReadonlySet<string> = new Set(["ninguno", "ninguna"]);
const isNone = (value: string) => NONE_WORDS.has(value.trim().toLowerCase());

/** `-33.812,-70.735[,500]` → la ubicación aproximada; otra cosa es un error en español. */
export function parseApproxArea(value: string): { lat: number; lng: number; radiusM?: number } {
  const parts = value.split(",").map((part) => part.trim());
  const numbers = parts.map(Number);
  const [lat, lng, radiusM] = numbers;
  const valid =
    (parts.length === 2 || parts.length === 3) &&
    parts.every((part) => part !== "") &&
    numbers.every(Number.isFinite) &&
    lat !== undefined &&
    lng !== undefined &&
    (radiusM === undefined || Number.isInteger(radiusM));
  if (!valid || lat === undefined || lng === undefined) {
    throw new CliError(
      "APPROX_AREA_INVALID",
      `La zona aproximada va como latitud,longitud[,radio en metros]: "${value}"`,
      "Ejemplo: --approx-area -33.812,-70.735,500 (un punto del sector, no la casa), o --approx-area ninguna",
    );
  }
  return radiusM === undefined ? { lat, lng } : { lat, lng, radiusM };
}

/** El estado de la página como lo lee el operador. */
export function renderListingPage(
  ref: string,
  state: ListingPageResponse,
  c: Io["colors"],
): string {
  const { page } = state;
  const lines = [
    `${c.bold(`Página pública de ${ref}`)}: ${page.enabled ? c.green("encendida") : "apagada"}`,
  ];
  if (state.url !== null) {
    lines.push(
      `  Enlace: ${state.url}${page.enabled ? "" : c.dim(" (no se ve mientras esté apagada)")}`,
    );
  } else {
    lines.push(
      `  Enlace: sin nombre todavía${state.suggestedSlug === null ? "" : c.dim(` (al encenderla: /p/${state.suggestedSlug})`)}`,
    );
  }
  lines.push(`  Recorrido 3D: ${page.tourUrl ?? "—"}`);
  lines.push(`  Video aéreo: ${page.aerialMediaId ?? "—"}`);
  lines.push(
    `  Zona aproximada: ${page.area === null ? "—" : `${page.area.lat}, ${page.area.lng} (radio ${page.area.radiusM} m)`}`,
  );
  lines.push(
    `  WhatsApp de contacto: ${state.hasContact ? "sí" : c.yellow("falta (la página va sin botón de contacto)")}`,
  );
  return lines.join("\n");
}

/**
 * `agentsales listing page <propiedad> [on|off] [--slug] [--tour-url] [--aerial] [--approx-area]
 * [--allow-no-contact] [--yes]` (F13-T05, ADR-0047): sin `on|off` ni cambios muestra el estado y el
 * enlace; con cambios y sin `on|off` los guarda sin encenderla ni apagarla. Encender es publicar
 * (D2): pregunta antes (`--yes` no pregunta).
 */
export function runListingPage(
  deps: ListingDeps & Pick<Terminal, "confirm">,
  ref: string,
  value: string | undefined,
  options: ListingPageOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const word = value?.trim().toLowerCase();
    if (word !== undefined && word !== "on" && word !== "off") {
      throw new CliError("LISTING_PAGE_STATE_INVALID", `Usa on u off: "${value}"`);
    }
    const changes: Omit<ListingPageBody, "enabled"> = {
      ...(options.slug === undefined ? {} : { slug: options.slug.trim() }),
      ...(options.tourUrl === undefined
        ? {}
        : { tourUrl: isNone(options.tourUrl) ? null : options.tourUrl.trim() }),
      ...(options.aerial === undefined
        ? {}
        : { aerialMediaId: isNone(options.aerial) ? null : options.aerial.trim() }),
      ...(options.approxArea === undefined
        ? {}
        : { approxArea: isNone(options.approxArea) ? null : parseApproxArea(options.approxArea) }),
      ...(options.allowNoContact ? { allowNoContact: true } : {}),
    };
    const brokers = await fetchBrokers(deps.client);
    const label = ref.trim();
    const id = await resolveListingId(deps.client, label, brokers, options.broker);
    const current = await unwrap(
      deps.client.listings[":id"].page.$get({ param: { id } }),
      listingPageResponseSchema,
    );
    const show = (state: ListingPageResponse) =>
      deps.print(
        options.json ? JSON.stringify(state, null, 2) : renderListingPage(label, state, c),
      );
    if (word === undefined && Object.keys(changes).length === 0) {
      show(current);
      return 0;
    }
    const enabled = word === undefined ? current.page.enabled : word === "on";
    if (enabled && !current.page.enabled && !options.yes) {
      const name = options.slug?.trim() || current.page.slug || current.suggestedSlug;
      const ok = await deps.confirm(
        `¿Encender la página pública de ${label}${name ? ` (/p/${name})` : ""}? Quedará visible para cualquiera que tenga el enlace`,
      );
      if (!ok) {
        deps.printError(c.yellow("No se cambió nada: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const state = await unwrap(
      deps.client.listings[":id"].page.$put({ param: { id }, json: { enabled, ...changes } }),
      listingPageResponseSchema,
    );
    if (!options.json) deps.print(`${c.green("✓")} Página pública de ${label} guardada`);
    show(state);
    return 0;
  });
}

export function register(program: Command, ctx: CliContext): void {
  const listing = program
    .command("listing")
    .description("Detalle de una propiedad, con sus atributos y medios")
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--json", "salida en JSON (con las URLs temporales de los medios)")
    .action((ref: string, options: ListingOptions) =>
      exitWith(() => runListing({ ...ctx, client: ctx.api() }, ref, options)),
    );
  const actions: Array<[ListingAction, string]> = [
    ["ready", "Deja lista una propiedad en borrador (con al menos una foto)"],
    ["pause", "Pausa la propiedad: pausa su aviso de Portal y desprograma lo programado"],
    ["resume", "Reanuda la propiedad y reactiva lo que pausó"],
    ["reopen", "Reabre una propiedad cerrada o archivada (borra el motivo; no publica nada)"],
    ["archive", "Archiva la propiedad (sin publicaciones vivas: ciérrala antes)"],
  ];
  for (const [action, description] of actions) {
    listing
      .command(action)
      .description(description)
      .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
      .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
      .option("--yes", "no pide confirmación")
      // `listing` también tiene `--broker` y commander se lo entrega al padre: `optsWithGlobals`
      // lo trae desde ahí (como en `plan list`, ensayo de la demo de F9).
      .action((ref: string, _options: ListingActionOptions, command: Command) =>
        exitWith(() =>
          runListingAction(
            { ...ctx, client: ctx.api() },
            action,
            ref,
            command.optsWithGlobals<ListingActionOptions>(),
          ),
        ),
      );
  }
  listing
    .command("music")
    .description("Elige la música del reel de la propiedad (o ninguna); se aplica al preparar")
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    .argument("<pista>", `${MUSIC_TRACK_IDS.join(", ")} o ${NO_MUSIC_WORD}`)
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .action((ref: string, value: string, _options: { broker?: string }, command: Command) =>
      exitWith(() =>
        runListingMusic(
          { ...ctx, client: ctx.api() },
          ref,
          value,
          command.optsWithGlobals<{ broker?: string }>(),
        ),
      ),
    );
  listing
    .command("page")
    .description(
      "La página pública de la propiedad (/p/<nombre>): sin on|off muestra su estado y su enlace",
    )
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    .argument("[estado]", "on (la enciende: es publicar) u off (la apaga)")
    .option("--slug <nombre>", "el nombre del enlace: minúsculas, números y guiones")
    .option("--tour-url <url>", "el enlace del recorrido 3D (https://), o ninguno")
    .option("--aerial <id_medio>", "el id de un video de la propiedad como video aéreo, o ninguno")
    .option(
      "--approx-area <lat,lng[,radio]>",
      "la zona aproximada: un punto del sector (no la casa) y el radio en metros (500), o ninguna",
    )
    .option(
      "--allow-no-contact",
      "encender aunque la marca no tenga WhatsApp (sin botón de contacto)",
    )
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--yes", "no pide confirmación al encender")
    .option("--json", "salida en JSON")
    .action(
      (ref: string, value: string | undefined, _options: ListingPageOptions, command: Command) =>
        exitWith(() =>
          runListingPage(
            { ...ctx, client: ctx.api() },
            ref,
            value,
            command.optsWithGlobals<ListingPageOptions>(),
          ),
        ),
    );
  // F13 etapa 2: la palabra clave de Instagram de la propiedad.
  registerListingKeyword(listing, ctx);
  listing
    .command("tour")
    .description(
      "El recorrido 3D propio (escaneos .spz de Scaniverse): list, add <archivo.spz> --name, edit <id_vista>, order <id_vista…>, remove <id_vista>",
    )
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    .argument("[accion]", "list (por defecto), add, edit, order o remove")
    .argument("[args...]", "el archivo (add), el id de la vista (edit, remove) o los ids en orden")
    .option("--name <nombre>", "el nombre de la vista («Exterior», «Living»)")
    .option("--camera <x,y,z>", "dónde parte la cámara (con --target), o ninguna (edit)")
    .option("--target <x,y,z>", "hacia dónde mira la cámara al partir")
    .option("--flip", "da vuelta la escena (si quedó cabeza abajo)")
    .option("--no-flip", "la deja derecha (edit)")
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--yes", "no pide confirmación al quitar")
    .option("--json", "salida en JSON")
    .action(
      (
        ref: string,
        action: string | undefined,
        args: string[],
        _options: ListingTourOptions,
        command: Command,
      ) =>
        exitWith(() =>
          runListingTour(
            {
              ...ctx,
              client: ctx.api(),
              sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
            },
            ref,
            action,
            args,
            command.optsWithGlobals<ListingTourOptions>(),
          ),
        ),
    );
  listing
    .command("close")
    .description(
      "Cierra la propiedad (vendida, arrendada o retirada): cierra Portal y deja Instagram y Marketplace en vivo como tareas a mano",
    )
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    // `.option` y no `.requiredOption`: el motivo que falta lo explica la CLI, en español.
    .option("--reason <motivo>", "vendida, arrendada o retirada")
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--yes", "no pide confirmación")
    .action((ref: string, _options: ListingActionOptions, command: Command) =>
      exitWith(() =>
        runListingAction(
          { ...ctx, client: ctx.api() },
          "close",
          ref,
          command.optsWithGlobals<ListingActionOptions>(),
        ),
      ),
    );
}
