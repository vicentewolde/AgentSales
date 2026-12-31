import {
  accountListResponseSchema,
  accountModeResponseSchema,
  accountRefreshResponseSchema,
  accountResponseSchema,
  marketplaceLoginResponseSchema,
  mercadoLibreAuthorizeUrlResponseSchema,
  type PlatformAccountView,
} from "@agentsales/api/contracts";
import {
  accountDisconnectText,
  accountOwnedBy,
  brokerHoldsListings,
  currentMarketplaceLoginError,
  discordWebhookUrlSchema,
  MARKETPLACE_LOGIN_CLIENT_WAIT_MS,
  MARKETPLACE_WAIT_MAX_POLL_FAILURES,
  MERCADOLIBRE_REFRESH_AGE_MS,
  marketplaceConnectCommand,
  marketplaceLoginErrorText,
  marketplaceLoginOutcome,
  mercadoLibreConnectCommands,
  PLATFORM_ACCOUNT_STATUS_TEXT,
  PLATFORM_TEXT,
  type Platform,
  POST_PLATFORMS,
  tokenStdinCommand,
  YOUTUBE_PRIVACY_STATUSES,
  type YouTubePrivacy,
} from "@agentsales/core";
import type { Command } from "commander";
import { z } from "zod";
import { ApiCallError, type ApiClient, unwrap } from "../api-client.js";
import type { Colors } from "../colors.js";
import { type CliContext, exitWith, type Terminal } from "../context.js";
import { CliError, formatDateTime, guarded, type Io, renderTable } from "../output.js";
import { registerAccountReplies } from "./instagram.js";
import { brokerSlugOf, fetchBrokers, manualConfirmHint } from "./shared.js";
import { type WaitDeps, waitForRun } from "./wait-run.js";

export type AccountsDeps = Io &
  Pick<Terminal, "stdinIsTty" | "readStdin" | "openUrl" | "confirm"> & {
    client: ApiClient;
    /** Para avisar de un vencimiento cercano. */
    now: () => Date;
    /** La espera del inicio de sesión de Marketplace (`waitForRun`). */
    sleep: WaitDeps["sleep"];
    /** Reloj monótono en milisegundos, para el tope de esa espera. */
    clock: WaitDeps["now"];
    wait?: WaitDeps["wait"];
  };

/** El mismo tope que `connectTokenBodySchema` de la API. */
const TOKEN_MAX_LENGTH = 4096;

/** Con 10 días o menos, el panel y la CLI avisan (spec F3 §4.6). */
const EXPIRY_WARNING_MS = 10 * 24 * 60 * 60 * 1000;

function expiryText(account: PlatformAccountView, now: Date, c: Colors): string {
  if (account.tokenExpiresAt === null) return "—";
  const text =
    formatDateTime(account.tokenExpiresAt) + (account.tokenExpiryEstimated ? " (estimado)" : "");
  if (account.status !== "connected") return c.dim(text);
  const left = account.tokenExpiresAt.getTime() - now.getTime();
  return left <= EXPIRY_WARNING_MS ? c.yellow(text) : text;
}

function paintStatus(account: PlatformAccountView, c: Colors): string {
  const text = PLATFORM_ACCOUNT_STATUS_TEXT[account.status] ?? account.status;
  if (account.status === "connected") return c.green(text);
  if (account.status === "revoked") return c.dim(text);
  return c.red(text);
}

/**
 * La última revisión: en Marketplace, cuándo el worker vio la sesión abierta (no hay token que
 * refrescar); en las demás, el último refresco del token.
 */
function lastCheckText(account: PlatformAccountView): string {
  const when =
    account.platform === "fb_marketplace" ? account.sessionCheckedAt : account.tokenRefreshedAt;
  return when === null ? "—" : formatDateTime(when);
}

/**
 * `agentsales accounts` (spec F3 §4.9, F5 §4.12): las cuentas conectadas, con su estado y
 * vencimiento; en Marketplace, la última sesión vista y, debajo, el último inicio de sesión que
 * falló.
 */
export function runAccounts(deps: AccountsDeps) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const [brokers, { accounts }] = await Promise.all([
      fetchBrokers(deps.client),
      unwrap(deps.client.accounts.$get({ query: {} }), accountListResponseSchema),
    ]);
    if (accounts.length === 0) {
      deps.print(c.yellow("No hay cuentas conectadas"));
      for (const platform of CONNECT_ORDER) {
        deps.print(
          c.dim(`→ Conecta ${PLATFORM_TEXT[platform] ?? platform} con: ${CONNECT_HINT[platform]}`),
        );
      }
      return 0;
    }
    const now = deps.now();
    deps.print(
      renderTable(
        ["ID", "CORREDOR", "CANAL", "CUENTA", "ESTADO", "VENCE", "ÚLTIMO REFRESCO"],
        accounts.map((account) => [
          account.id,
          brokers.get(account.brokerId)?.slug ?? account.brokerId,
          // F9-T15: una red con modo por cuenta dice si publica a mano.
          account.publishingMode === "manual"
            ? `${PLATFORM_TEXT[account.platform] ?? account.platform} (a mano)`
            : (PLATFORM_TEXT[account.platform] ?? account.platform),
          account.displayName,
          paintStatus(account, c),
          expiryText(account, now, c),
          lastCheckText(account),
        ]),
        c,
      ),
    );
    for (const account of accounts) {
      const error = currentMarketplaceLoginError(account);
      if (error === null) continue;
      deps.print(
        c.yellow(
          `  ${account.displayName}: el inicio de sesión del ${formatDateTime(error.at)} falló: ${error.message}`,
        ),
      );
    }
    // X (F9-T16): el tope de gasto del mes de cada cuenta.
    for (const account of accounts) {
      if (account.platform !== "x" || account.spendLimitUsd === undefined) continue;
      deps.print(
        c.dim(
          `  ${account.displayName}: tope de gasto en X de ${usdText(account.spendLimitUsd)} al mes (accounts spend-limit ${account.id} <dólares>)`,
        ),
      );
    }
    if (accounts.some((account) => account.status === "expired" || account.status === "error")) {
      deps.print(c.dim("→ Una cuenta vencida o con error se reconecta con accounts connect"));
    }
    // F9-T19: las redes sin ninguna cuenta (de las que alguien de la lista puede usar), con su
    // comando. Portal y Marketplace solo si algún corredor tiene propiedades (una marca no).
    const listings = [...brokers.values()].some((broker) => brokerHoldsListings(broker));
    const missing = CONNECT_ORDER.filter(
      (platform) =>
        (listings || (POST_PLATFORMS as readonly Platform[]).includes(platform)) &&
        !accounts.some((account) => account.platform === platform && account.status !== "revoked"),
    );
    if (missing.length > 0) {
      deps.print(
        c.dim(
          `Sin cuenta: ${missing.map((platform) => PLATFORM_TEXT[platform] ?? platform).join(", ")}`,
        ),
      );
      for (const platform of missing) {
        deps.print(c.dim(`→ ${PLATFORM_TEXT[platform] ?? platform}: ${CONNECT_HINT[platform]}`));
      }
    }
    return 0;
  });
}

/** El orden en que la lista sugiere conectar las plataformas. */
const CONNECT_ORDER: readonly Platform[] = [
  "instagram",
  "portal_inmobiliario",
  "fb_marketplace",
  "discord",
  "linkedin",
  "x",
  "tiktok",
  "youtube",
];

/**
 * Cómo se conecta cada plataforma (F9-T19): el comando de la CLI, y lo que necesita. Instagram,
 * LinkedIn, X, TikTok y YouTube también tienen su botón en Cuentas del panel.
 */
const CONNECT_HINT: Readonly<Record<Platform, string>> = {
  instagram:
    "pbpaste | pnpm -s cli accounts connect instagram --broker <slug> --token-stdin (con HTTPS, el botón de Cuentas)",
  portal_inmobiliario: "pnpm -s cli accounts connect mercadolibre --broker <slug>",
  fb_marketplace: "pnpm -s cli accounts connect marketplace --broker <slug>",
  discord:
    "pbpaste | pnpm -s cli accounts connect discord --broker <slug> --webhook-stdin (la URL del webhook del canal)",
  linkedin: "pnpm -s cli accounts connect linkedin --broker <slug> (queda a mano)",
  x: "pnpm -s cli accounts connect x --broker <slug> (con tope de gasto: accounts spend-limit)",
  tiktok: "pnpm -s cli accounts connect tiktok --broker <slug> (el video queda como borrador)",
  youtube:
    "pnpm -s cli accounts connect youtube --broker <slug> (solo marcas propias; sube no listado: accounts youtube-privacy)",
};

export type ConnectOptions = {
  broker?: string;
  tokenStdin?: boolean;
  urlStdin?: boolean;
  /** Marketplace: el nombre de la cuenta (por defecto "Facebook de <corredor>"). */
  label?: string;
  /**
   * Marketplace a mano (F7, ADR-0023) o Instagram a mano de una marca (F9.6, ADR-0041): se publica
   * a mano, sin el perfil ni el token.
   */
  manual?: boolean;
  /** Instagram a mano (F9.6): el usuario de la cuenta. */
  handle?: string;
  /** Instagram por OAuth (F13, D7): pedir también los permisos de comentarios y mensajes. */
  respuestas?: boolean;
  /** Discord (F9-T14): la URL del webhook por la entrada estándar. */
  webhookStdin?: boolean;
};

/** El largo máximo de la URL del webhook pegada (el mismo tope que `discordConnectBodySchema`). */
const WEBHOOK_URL_MAX_LENGTH = 512;

/** El comando que pega la URL del webhook de Discord (`broker` ya validado por `brokerSlugOf`). */
const webhookStdinCommand = (broker: string) =>
  `pbpaste | pnpm -s cli accounts connect discord --broker ${broker} --webhook-stdin`;

/**
 * `agentsales accounts connect discord --broker <slug> --webhook-stdin` (spec F9 §4.6, F9-T14): lee
 * la URL del webhook del canal desde la entrada estándar (`pbpaste | …`), nunca de un argumento ni
 * de la terminal; revisa que sea la de un webhook (`discordWebhookUrlSchema`, de T02) antes de
 * mandarla, y la API la lee en Discord sin publicar y la guarda cifrada. Nunca la imprime ni la pone
 * en un error.
 */
async function connectDiscord(
  deps: AccountsDeps,
  broker: string,
  webhookStdin: boolean,
): Promise<number> {
  const c = deps.colors;
  const pipeCommand = webhookStdinCommand(broker);
  if (!webhookStdin || deps.stdinIsTty()) {
    throw new CliError(
      "WEBHOOK_STDIN_REQUIRED",
      "La URL del webhook va por la entrada estándar, no escrita en la terminal: es el secreto del canal",
      `Copia la URL (Ajustes del servidor > Integraciones > Webhooks > Copiar URL del webhook) y corre: ${pipeCommand}`,
    );
  }
  const webhookUrl = (await deps.readStdin()).trim();
  if (webhookUrl === "") {
    throw new CliError(
      "WEBHOOK_URL_MISSING",
      "No llegó ninguna URL por la entrada estándar",
      pipeCommand,
    );
  }
  // Sin mostrar lo recibido: un pegado de otra cosa no se manda a la API.
  if (
    webhookUrl.length > WEBHOOK_URL_MAX_LENGTH ||
    !discordWebhookUrlSchema.safeParse(webhookUrl).success
  ) {
    throw new CliError(
      "DISCORD_WEBHOOK_URL_INVALID",
      "Lo que llegó por la entrada estándar no es la URL de un webhook de Discord (https://discord.com/api/webhooks/…)",
      "Copia solo la URL con «Copiar URL del webhook» y vuelve a intentarlo",
    );
  }
  const { account } = await unwrap(
    deps.client.accounts.discord.connect.$post({ json: { broker, webhookUrl } }),
    accountResponseSchema,
  );
  deps.print(`${c.green("✓")} Conectado el webhook ${account.displayName} de Discord (${broker})`);
  deps.print(
    c.dim(
      "  Un canal por marca: si había otro webhook, quedó desconectado. Para cambiarlo, conecta el nuevo igual",
    ),
  );
  return 0;
}

/**
 * `agentsales accounts connect tiktok --broker <slug>` (spec F9 §4.7, F9-T26): TikTok se conecta
 * con Login Kit (OAuth) en el navegador, como Instagram con HTTPS. Imprime y abre el inicio del
 * OAuth que da la API (`connect.tiktok.startUrl`, en el host de `TIKTOK_REDIRECT_URI`) con el
 * corredor; el navegador necesita la sesión del panel en ese host. La vuelta la recibe la API (el
 * `state` firmado y de un solo uso) y termina en Cuentas del panel. Sin el par de la app en la API,
 * `TIKTOK_NOT_CONFIGURED`.
 */
async function connectTikTok(deps: AccountsDeps, broker: string): Promise<number> {
  const c = deps.colors;
  const { connect } = await unwrap(
    deps.client.accounts.$get({ query: {} }),
    accountListResponseSchema,
  );
  if (!connect.tiktok.configured) {
    throw new CliError(
      "TIKTOK_NOT_CONFIGURED",
      "A la API le falta la app de TikTok (TIKTOK_CLIENT_KEY y TIKTOK_CLIENT_SECRET)",
      "Crea la app en developers.tiktok.com (Login Kit y Content Posting API), anota TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET y TIKTOK_REDIRECT_URI en el .env de la API y reiníciala (docs/08-guia-operador.md, docs/integraciones/tiktok.md)",
    );
  }
  // El host lo decide la API (el de la URI de retorno: la cookie del `state` lo distingue).
  const url = `${connect.tiktok.startUrl}?broker=${encodeURIComponent(broker)}`;
  deps.print(`Abre este enlace para conectar TikTok: ${url}`);
  deps.openUrl(url);
  deps.print(
    c.dim(
      "  En ese navegador necesitas la sesión del panel. Autoriza con la cuenta de TikTok y deja marcado el permiso de subir videos",
    ),
  );
  deps.print(c.dim("→ Al terminar, revisa la cuenta con: agentsales accounts"));
  return 0;
}

/**
 * `agentsales accounts connect youtube --broker <slug>` (F9.8, ADR-0045): el canal de YouTube de
 * una **marca propia** se conecta con el OAuth de Google en el navegador, como TikTok. Imprime y
 * abre el inicio que da la API (`connect.youtube.startUrl`) con el corredor; el navegador necesita
 * la sesión del panel (de administrador) en ese host. Si el corredor no es propio, la API responde
 * 403. Sin el par de la app, `YOUTUBE_NOT_CONFIGURED`; un servidor anterior a YouTube,
 * `YOUTUBE_NOT_SUPPORTED`.
 */
async function connectYouTube(deps: AccountsDeps, broker: string): Promise<number> {
  const c = deps.colors;
  const { connect } = await unwrap(
    deps.client.accounts.$get({ query: {} }),
    accountListResponseSchema,
  );
  if (connect.youtube === undefined) {
    throw new CliError(
      "YOUTUBE_NOT_SUPPORTED",
      "El servidor todavía no tiene YouTube",
      "Actualiza el servidor (docs/10-despliegue.md)",
    );
  }
  if (!connect.youtube.allowed) {
    throw new CliError("FORBIDDEN", "YouTube lo conecta el administrador, en una marca propia");
  }
  if (!connect.youtube.configured) {
    throw new CliError(
      "YOUTUBE_NOT_CONFIGURED",
      "A la API le falta la app de Google (YOUTUBE_CLIENT_ID y YOUTUBE_CLIENT_SECRET)",
      "Crea el cliente web en console.cloud.google.com con la YouTube Data API v3, anota YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET y YOUTUBE_REDIRECT_URI en el .env de la API y reiníciala (docs/integraciones/youtube.md §8)",
    );
  }
  const url = `${connect.youtube.startUrl}?broker=${encodeURIComponent(broker)}`;
  deps.print(`Abre este enlace para conectar YouTube: ${url}`);
  deps.openUrl(url);
  deps.print(
    c.dim(
      "  En ese navegador necesitas la sesión del panel. Elige el canal de la marca y deja marcado el permiso de administrar tus videos",
    ),
  );
  deps.print(
    c.dim(
      "→ Los videos suben no listados; para que salgan públicos: agentsales accounts youtube-privacy <id> public (después de la prueba E3)",
    ),
  );
  return 0;
}

/** El largo máximo de la dirección de vuelta pegada (la API acepta hasta 4096 por valor). */
const PASTED_URL_MAX_LENGTH = 8192;

/** El comando que pega la dirección de vuelta de Mercado Libre (spec F4 §4.2, paso 3; core). */
const urlStdinCommand = (broker: string) => mercadoLibreConnectCommands(broker).paste;

/** La dirección sin query ni fragmento, para comparar con la registrada. */
const withoutQuery = (url: URL) => `${url.origin}${url.pathname}`;

/**
 * `agentsales accounts connect mercadolibre --broker <slug> [--url-stdin]` (spec F4 §4.2 y §4.12):
 * - sin `--url-stdin`: pide a la API el enlace de autorización (con el `state` firmado, 10 min),
 *   lo imprime, lo abre y explica el paso siguiente; en un servidor con vuelta automática (F8-T19)
 *   dice que se conecta con el botón del panel;
 * - con `--url-stdin`: lee la dirección de vuelta pegada (`pbpaste | …`, nunca de un argumento),
 *   revisa que sea la registrada, saca el `code` y el `state` y conecta. Nunca muestra la dirección
 *   ni el código, ni los pone en un error.
 */
async function connectMercadoLibre(
  deps: AccountsDeps,
  broker: string,
  urlStdin: boolean,
): Promise<number> {
  const c = deps.colors;
  const pipeCommand = urlStdinCommand(broker);
  if (!urlStdin) {
    // Con el dominio (F8-T19) la vuelta es automática: Mercado Libre vuelve a la API, que termina
    // en el panel, y no queda ninguna dirección con error que pegar. Se conecta con el botón.
    const { connect } = await unwrap(
      deps.client.accounts.$get({ query: {} }),
      accountListResponseSchema,
    );
    if (connect.mercadolibre.automatic) {
      throw new CliError(
        "MERCADOLIBRE_USE_PANEL",
        "En este servidor Mercado Libre se conecta con el botón del panel: la vuelta es automática",
        "Abre el panel, entra a Cuentas y pulsa Conectar Mercado Libre del corredor",
      );
    }
    const { url } = await unwrap(
      deps.client.accounts.mercadolibre["authorize-url"].$post({ json: { broker } }),
      mercadoLibreAuthorizeUrlResponseSchema,
    );
    deps.print(`Abre este enlace y autoriza con la cuenta administradora: ${url}`);
    deps.openUrl(url);
    deps.print(
      c.dim(
        "→ Después de autorizar, el navegador muestra un error de conexión: es lo esperado. Si en cambio muestra un aviso de certificado, no continúes. En los dos casos, copia la dirección completa de la barra (vale 10 min) y corre:",
      ),
    );
    deps.print(`  ${pipeCommand}`);
    return 0;
  }

  if (deps.stdinIsTty()) {
    throw new CliError(
      "URL_STDIN_REQUIRED",
      "La dirección va por la entrada estándar, no escrita en la terminal",
      `Copia la dirección de la barra y corre: ${pipeCommand}`,
    );
  }
  const pasted = (await deps.readStdin()).trim();
  if (pasted === "") {
    throw new CliError(
      "URL_MISSING",
      "No llegó ninguna dirección por la entrada estándar",
      pipeCommand,
    );
  }
  let url: URL | null = null;
  if (pasted.length <= PASTED_URL_MAX_LENGTH && !/\s/.test(pasted)) {
    try {
      url = new URL(pasted);
    } catch {
      url = null;
    }
  }
  // Sin mostrar lo recibido: puede traer el código.
  if (url === null) {
    throw new CliError(
      "URL_INVALID",
      "Lo que llegó por la entrada estándar no parece una dirección (tiene espacios o saltos de línea, o es demasiado largo)",
      "Copia solo la dirección de la barra después de autorizar y vuelve a intentarlo",
    );
  }
  const { connect } = await unwrap(
    deps.client.accounts.$get({ query: {} }),
    accountListResponseSchema,
  );
  const expected = new URL(connect.mercadolibre.redirectUri);
  if (withoutQuery(url) !== withoutQuery(expected)) {
    throw new CliError(
      "URL_NOT_REDIRECT",
      `La dirección pegada no es la de vuelta registrada (${connect.mercadolibre.redirectUri})`,
      "Copia la dirección de la pestaña que quedó con el error de conexión, después de autorizar",
    );
  }
  if (url.searchParams.has("error")) {
    throw new CliError(
      "OAUTH_DENIED",
      "Mercado Libre no entregó la autorización (se canceló o se rechazó)",
      `Pide el enlace de nuevo con: pnpm -s cli accounts connect mercadolibre --broker ${broker}`,
    );
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code === null || code === "" || state === null || state === "") {
    throw new CliError(
      "URL_INCOMPLETE",
      "A la dirección pegada le falta el código o el state: cópiala completa, después de autorizar",
      `Pide el enlace de nuevo con: pnpm -s cli accounts connect mercadolibre --broker ${broker}`,
    );
  }
  const { account } = await unwrap(
    deps.client.accounts.mercadolibre.connect.$post({ json: { broker, code, state } }),
    accountResponseSchema,
  );
  deps.print(`${c.green("✓")} Conectada ${account.displayName} (${broker})`);
  if (account.permissions !== null) {
    deps.print(c.dim(`  Permisos: ${account.permissions.join(", ")}`));
  }
  if (account.tokenExpiresAt !== null) {
    deps.print(
      c.dim(
        `  El acceso se renueva solo; si no se usa, vence ${formatDateTime(account.tokenExpiresAt)} (estimado)`,
      ),
    );
  }
  return 0;
}

/** Lo que se espera del inicio de sesión de Marketplace: el resultado y la cuenta, si conectó. */
type LoginWait = { status: "pending" | "connected" | "failed"; code?: string; name?: string };

/**
 * `agentsales accounts connect marketplace --broker <slug> [--label <nombre>]` (spec F5 §4.2 y
 * §4.12): pide al worker abrir una ventana de Chromium con Facebook, donde el operador inicia
 * sesión **a mano** (también la verificación, si la pide), y espera mirando `GET /accounts` hasta
 * que la sesión quede vista o el inicio falle (`marketplaceLoginOutcome`, core), con un tope de
 * unos 11 min. Abre Facebook en cualquier modo: no publica (ADR-0017 punto 7). Sale con 1 si falló
 * o si deja de esperar.
 */
async function connectMarketplace(
  deps: AccountsDeps,
  broker: string,
  label: string | undefined,
): Promise<number> {
  const c = deps.colors;
  const name = label?.trim();
  const { brokerId, requestedAt } = await unwrap(
    deps.client.accounts.marketplace.login.$post({
      json: { broker, ...(name === undefined || name === "" ? {} : { label: name }) },
    }),
    marketplaceLoginResponseSchema,
  ).catch((error: unknown) => {
    if (error instanceof ApiCallError && error.code === "MARKETPLACE_PROFILE_ACTION_PENDING") {
      throw new CliError(
        error.code,
        error.apiMessage ?? error.message,
        `Espera un momento y vuelve a correr ${marketplaceConnectCommand(broker)}`,
      );
    }
    throw error;
  });
  deps.print(
    "Se abrirá una ventana de Chromium con Facebook: inicia sesión ahí a mano (también la verificación, si la pide). Espero hasta 10 min.",
  );
  deps.print(c.dim("  El worker abre la ventana: tiene que estar corriendo (pnpm dev)"));
  // La primera conexión que falla no tiene cuenta donde anotar el motivo: la CLI no lo ve.
  deps.print(
    c.dim("  Si cierras la ventana sin iniciar sesión, corta con Ctrl+C y vuelve a intentarlo"),
  );
  const check = async (): Promise<LoginWait> => {
    const { accounts } = await unwrap(
      deps.client.accounts.$get({ query: {} }),
      accountListResponseSchema,
    );
    const result = marketplaceLoginOutcome(accounts, { brokerId, requestedAt });
    if (result.outcome === "failed") return { status: "failed", code: result.code };
    if (result.outcome === "pending") return { status: "pending" };
    const account = accounts.find(
      (item) =>
        accountOwnedBy(item, brokerId) &&
        item.platform === "fb_marketplace" &&
        item.status === "connected",
    );
    return { status: "connected", ...(account === undefined ? {} : { name: account.displayName }) };
  };
  const done = await waitForRun<LoginWait>(
    {
      ...deps,
      now: deps.clock,
      wait: {
        maxWaitMs: MARKETPLACE_LOGIN_CLIENT_WAIT_MS,
        maxPollFailures: MARKETPLACE_WAIT_MAX_POLL_FAILURES,
        ...deps.wait,
      },
    },
    {
      run: { status: "pending" },
      fetch: check,
      isTerminal: (wait) => wait.status !== "pending",
      progress: () => "esperando el inicio de sesión",
      // La cuenta no tiene `queued`: el aviso de "¿está corriendo el worker?" ya se dio arriba.
      isQueued: () => false,
      laterCommand: "agentsales accounts",
      noun: "el inicio de sesión",
    },
  );
  if (done === null) {
    deps.printError(
      c.dim(
        `→ Si la ventana nunca se abrió, revisa que el worker esté corriendo (pnpm dev) y vuelve a correr ${marketplaceConnectCommand(broker)}`,
      ),
    );
    return 1;
  }
  if (done.status === "failed") {
    deps.printError(c.red(`✗ ${marketplaceLoginErrorText(done.code ?? "")}`));
    deps.printError(c.dim(`→ Vuelve a intentarlo con ${marketplaceConnectCommand(broker)}`));
    return 1;
  }
  deps.print(`${c.green("✓")} Conectada ${done.name ?? "la cuenta de Marketplace"} (${broker})`);
  deps.print(
    c.dim(
      "  La sesión queda en un perfil de Chromium de este equipo; AgentSales no guarda tu clave",
    ),
  );
  return 0;
}

/**
 * `agentsales accounts connect instagram --broker <slug> --manual --handle <usuario>` (F9.6-T02,
 * ADR-0041; administrador): activa Instagram a mano para una marca, sin token ni Meta. Una cuenta de
 * Instagram por la API de la marca queda desconectada, salvo que tenga publicaciones por salir.
 */
async function connectInstagramManual(
  deps: AccountsDeps,
  broker: string,
  handle: string | undefined,
): Promise<number> {
  const c = deps.colors;
  if (handle === undefined || handle.trim() === "") {
    throw new CliError(
      "HANDLE_REQUIRED",
      "Falta --handle <usuario>: el usuario de la cuenta de Instagram (sin @ o con él)",
    );
  }
  const { account } = await unwrap(
    deps.client.accounts.instagram.manual.$post({ json: { broker, handle } }),
    accountResponseSchema,
  );
  deps.print(`${c.green("✓")} Instagram a mano activado para ${broker} (${account.displayName})`);
  deps.print(
    c.dim(
      "  A la hora de cada publicación el panel deja el texto y las imágenes listos; tú publicas desde la app de Instagram y confirmas con «Ya lo publiqué»",
    ),
  );
  return 0;
}

/**
 * `agentsales accounts connect marketplace --broker <slug> --manual` (spec F7 §4.8, ADR-0023;
 * administrador): activa Marketplace a mano, sin abrir Facebook. Reemplaza al perfil del corredor.
 */
async function connectMarketplaceManual(deps: AccountsDeps, broker: string): Promise<number> {
  const c = deps.colors;
  const { account } = await unwrap(
    deps.client.accounts.marketplace.manual.$post({ json: { broker } }),
    accountResponseSchema,
  );
  deps.print(`${c.green("✓")} Marketplace a mano activado para ${broker} (${account.displayName})`);
  deps.print(
    c.dim(
      "  Al publicar, el sistema deja listos el texto, las fotos y el precio; el corredor lo publica y confirma con el enlace",
    ),
  );
  return 0;
}

/**
 * `agentsales accounts connect linkedin --broker <slug>` (spec F9 §4.6 y §4.7, F9-T15): LinkedIn se
 * conecta con su OAuth en el navegador, nunca pegando un token. La CLI pide a la API dónde empieza
 * (`connect.linkedin.startUrl`, en el host de la dirección de retorno), le suma el corredor y lo abre:
 * el inicio usa la sesión del panel de ese navegador, firma el `state` (de un solo uso) y manda a
 * LinkedIn; la vuelta conecta la cuenta en modo a mano (D5) y termina en Cuentas del panel.
 */
async function connectLinkedIn(deps: AccountsDeps, broker: string): Promise<number> {
  const c = deps.colors;
  const { connect } = await unwrap(
    deps.client.accounts.$get({ query: {} }),
    accountListResponseSchema,
  );
  if (!connect.linkedin.configured) {
    throw new CliError(
      "LINKEDIN_NOT_CONFIGURED",
      "A la API le falta la app de LinkedIn: LINKEDIN_CLIENT_ID y LINKEDIN_CLIENT_SECRET",
      "Créala en linkedin.com/developers (Share on LinkedIn y Sign In with LinkedIn), anota LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET y LINKEDIN_REDIRECT_URI en .env y reinicia la API (docs/08-guia-operador.md, docs/integraciones/linkedin.md)",
    );
  }
  const url = `${connect.linkedin.startUrl}?broker=${encodeURIComponent(broker)}`;
  deps.print(`Abre este enlace para conectar LinkedIn: ${url}`);
  deps.openUrl(url);
  deps.print(
    c.dim(
      "→ Ábrelo en el navegador donde tienes el panel abierto (usa tu sesión). Autoriza en LinkedIn y vuelves a Cuentas",
    ),
  );
  deps.print(
    c.dim(
      "  La cuenta queda a mano: AgentSales deja el texto listo y tú publicas y pegas el enlace. El acceso dura 60 días: la agenda avisa antes de que venza",
    ),
  );
  deps.print(c.dim("→ Al terminar, revisa la cuenta con: agentsales accounts"));
  return 0;
}

/**
 * `agentsales accounts connect instagram --broker <slug> --token-stdin` (spec F3 §4.6 y D4): lee el
 * token largo de Generate token desde la entrada estándar (`pbpaste | …`), nunca de un argumento,
 * y no lo muestra ni lo pone en un error. Sin `--token-stdin`, solo si la API ofrece el OAuth
 * (`https`, F7), imprime el enlace de conexión y lo abre en el navegador.
 */
export function runConnect(deps: AccountsDeps, platform: string, options: ConnectOptions = {}) {
  const c = deps.colors;
  const channel = platform.trim().toLowerCase();
  return guarded(deps, async () => {
    // X (F9-T16): OAuth con PKCE en el navegador, con la sesión del panel.
    if (channel === "x") return connectX(deps, options);
    if (
      channel !== "instagram" &&
      channel !== "mercadolibre" &&
      channel !== "marketplace" &&
      channel !== "discord" &&
      channel !== "linkedin" &&
      channel !== "tiktok" &&
      channel !== "youtube"
    ) {
      throw new CliError(
        "PLATFORM_INVALID",
        `Se conecta instagram, mercadolibre, marketplace, discord, linkedin, x, tiktok o youtube: "${platform}"`,
      );
    }
    // Instagram a mano (F9.6, ADR-0041): `--manual --handle <usuario>`, sin el token.
    if (options.respuestas && (channel !== "instagram" || options.manual || options.tokenStdin)) {
      throw new CliError(
        "OPTION_NOT_FOR_PLATFORM",
        "--respuestas es de Instagram por OAuth (sin --manual ni --token-stdin): accounts connect instagram --broker <slug> --respuestas",
      );
    }
    if (channel === "instagram" && options.manual && options.tokenStdin) {
      throw new CliError(
        "OPTION_NOT_FOR_PLATFORM",
        "--token-stdin no va con --manual: Instagram a mano no usa token; para conectar por la API, quita --manual",
      );
    }
    if (options.handle !== undefined && !(channel === "instagram" && options.manual)) {
      throw new CliError(
        "OPTION_NOT_FOR_PLATFORM",
        "--handle es solo de Instagram a mano: accounts connect instagram --broker <slug> --manual --handle <usuario>",
      );
    }
    // Una opción de otro canal no se ignora en silencio.
    const foreign =
      options.tokenStdin && channel !== "instagram"
        ? "--token-stdin"
        : options.urlStdin && channel !== "mercadolibre"
          ? "--url-stdin"
          : options.webhookStdin && channel !== "discord"
            ? "--webhook-stdin"
            : options.label !== undefined && channel !== "marketplace"
              ? "--label"
              : options.manual && channel !== "marketplace" && channel !== "instagram"
                ? "--manual"
                : options.manual && options.label !== undefined
                  ? "--label"
                  : null;
    if (foreign !== null) {
      throw new CliError(
        "OPTION_NOT_FOR_PLATFORM",
        `${foreign} no es para ${channel}${options.manual && channel === "marketplace" ? " a mano" : ""}: Instagram usa --token-stdin; Mercado Libre, --url-stdin; Marketplace, --label (o --manual, sin --label); Instagram a mano de una marca, --manual --handle; Discord, --webhook-stdin; LinkedIn, X, TikTok y YouTube, ninguna`,
      );
    }
    if (options.broker === undefined) {
      throw new CliError("BROKER_REQUIRED", "Falta --broker <slug>: el corredor de la cuenta");
    }
    const broker = brokerSlugOf(options.broker);
    if (channel === "discord") return connectDiscord(deps, broker, options.webhookStdin === true);
    if (channel === "linkedin") return connectLinkedIn(deps, broker);
    if (channel === "tiktok") return connectTikTok(deps, broker);
    if (channel === "youtube") return connectYouTube(deps, broker);
    if (channel === "mercadolibre")
      return connectMercadoLibre(deps, broker, options.urlStdin === true);
    if (channel === "instagram" && options.manual)
      return connectInstagramManual(deps, broker, options.handle);
    if (channel === "marketplace" && options.manual) return connectMarketplaceManual(deps, broker);
    if (channel === "marketplace") return connectMarketplace(deps, broker, options.label);
    const pipeCommand = tokenStdinCommand(broker);

    if (!options.tokenStdin) {
      const { connect } = await unwrap(
        deps.client.accounts.$get({ query: {} }),
        accountListResponseSchema,
      );
      if (!connect.instagram.oauth) {
        throw new CliError(
          "OAUTH_UNAVAILABLE",
          "Meta no acepta la conexión por OAuth con http://localhost: conecta con el token del panel de Meta (Generate token)",
          `Copia el token y corre: ${pipeCommand}`,
        );
      }
      // El host lo decide la API (el de la URI de retorno: la cookie del `state` lo distingue). Con
      // `--respuestas` (F13, D7), también los permisos de comentarios y mensajes.
      const url = `${connect.instagram.startUrl}?broker=${encodeURIComponent(broker)}${options.respuestas ? "&respuestas=1" : ""}`;
      deps.print(`Abre este enlace para conectar Instagram: ${url}`);
      deps.openUrl(url);
      deps.print(c.dim("→ Al terminar, revisa la cuenta con: agentsales accounts"));
      return 0;
    }

    if (deps.stdinIsTty()) {
      throw new CliError(
        "TOKEN_STDIN_REQUIRED",
        "El token va por la entrada estándar, no escrito en la terminal",
        `Copia el token de Generate token y corre: ${pipeCommand}`,
      );
    }
    const token = (await deps.readStdin()).trim();
    if (token === "") {
      throw new CliError(
        "TOKEN_MISSING",
        "No llegó ningún token por la entrada estándar",
        pipeCommand,
      );
    }
    // Sin mostrar lo recibido: un pegado de varias líneas o de otra cosa no se manda a la API.
    if (token.length > TOKEN_MAX_LENGTH || /\s/.test(token)) {
      throw new CliError(
        "TOKEN_INVALID",
        "Lo que llegó por la entrada estándar no parece un token (tiene espacios o saltos de línea, o es demasiado largo)",
        "Copia solo el token de Generate token y vuelve a intentarlo",
      );
    }
    const { account } = await unwrap(
      deps.client.accounts["connect-token"].$post({
        json: { broker, platform: "instagram", token },
      }),
      accountResponseSchema,
    );
    deps.print(`${c.green("✓")} Conectada ${account.displayName} (${broker})`);
    if (account.tokenExpiresAt !== null) {
      deps.print(
        c.dim(
          `  Vence ${formatDateTime(account.tokenExpiresAt)}${account.tokenExpiryEstimated ? " (estimado: se conoce el real al renovarlo, desde mañana)" : ""}`,
        ),
      );
    }
    return 0;
  });
}

/** Dólares en español de Chile: `US$10`, `US$2,5`. */
const usdText = (value: number) =>
  `US$${value.toLocaleString("es-CL", { maximumFractionDigits: 4 })}`;

/**
 * `agentsales accounts connect x --broker <slug>` (F9-T16, spec F9 §4.7): imprime y abre el inicio
 * del OAuth con PKCE de X (`connect.x.startUrl?broker=<slug>`), que pide la sesión del panel en ese
 * mismo host (en el Mac, `http://127.0.0.1`: X no acepta `localhost`). El verificador de PKCE y el
 * `state` los arma la API; la CLI no ve ningún token.
 */
async function connectX(deps: AccountsDeps, options: ConnectOptions): Promise<number> {
  const c = deps.colors;
  const foreign = options.tokenStdin
    ? "--token-stdin"
    : options.urlStdin
      ? "--url-stdin"
      : options.webhookStdin
        ? "--webhook-stdin"
        : options.label !== undefined
          ? "--label"
          : options.manual
            ? "--manual"
            : null;
  if (foreign !== null) {
    throw new CliError(
      "OPTION_NOT_FOR_PLATFORM",
      `${foreign} no es para x: X se conecta en el navegador con el enlace que da este comando`,
    );
  }
  if (options.broker === undefined) {
    throw new CliError(
      "BROKER_REQUIRED",
      "Falta --broker <slug>: la marca o el corredor de la cuenta",
    );
  }
  const broker = brokerSlugOf(options.broker);
  const { connect } = await unwrap(
    deps.client.accounts.$get({ query: {} }),
    accountListResponseSchema,
  );
  if (!connect.x.configured) {
    throw new CliError(
      "X_NOT_CONFIGURED",
      "A la API le falta la app de X (X_CLIENT_ID y X_CLIENT_SECRET)",
      "Créala en console.x.com (OAuth 2.0, lectura y escritura), anota X_CLIENT_ID, X_CLIENT_SECRET y X_REDIRECT_URI en .env y reinicia la API (docs/08-guia-operador.md, docs/integraciones/x.md)",
    );
  }
  const url = `${connect.x.startUrl}?broker=${encodeURIComponent(broker)}`;
  deps.print(`Abre este enlace para conectar X: ${url}`);
  deps.print(
    c.dim(
      `  Necesita la sesión del panel en ${new URL(connect.x.startUrl).origin} (en el Mac, entra al panel por 127.0.0.1 y no por localhost)`,
    ),
  );
  deps.openUrl(url);
  deps.print(c.dim("→ Al terminar, revisa la cuenta con: agentsales accounts"));
  return 0;
}

/**
 * `agentsales accounts spend-limit <id> <dólares>` (F9-T16, spec F9 §4.12; administrador): el tope
 * de gasto del mes de una cuenta de X. Pasado el tope, una publicación queda `failed` con la causa
 * sin llamar a X. Acepta `2,5` y `2.5`.
 */
export function runSpendLimit(deps: AccountsDeps, id: string, amount: string) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = accountIdOf(id);
    const text = amount.trim().replace(/^US\$/i, "").replace(",", ".");
    const spendLimitUsd = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
    if (!Number.isFinite(spendLimitUsd)) {
      throw new CliError(
        "X_SPEND_LIMIT_INVALID",
        "El tope va en dólares, de 0 a 1.000 (por ejemplo 10 o 2,5)",
      );
    }
    const { account } = await unwrap(
      deps.client.accounts[":id"]["spend-limit"].$post({
        param: { id: accountId },
        json: { spendLimitUsd },
      }),
      accountResponseSchema,
    );
    deps.print(
      `${c.green("✓")} Tope de gasto de ${account.displayName} en X: ${usdText(account.spendLimitUsd ?? spendLimitUsd)} al mes`,
    );
    deps.print(c.dim("  Es el tope de AgentSales; el de la consola de X es aparte (y manda)"));
    return 0;
  });
}

export type RefreshOptions = { force?: boolean };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `agentsales accounts refresh <id> [--force]` (spec F3 §4.6 y F4 §4.3): renueva el acceso de una
 * cuenta con la política de su plataforma y espera el resultado. En Instagram, `--force` salta solo
 * el tope de 30 días, nunca el mínimo de 24 h; en Mercado Libre, sin `--force` renueva si pasaron
 * 7 días, y con `--force` siempre. Sale con 1 si la cuenta quedó vencida.
 */
export function runRefresh(deps: AccountsDeps, id: string, options: RefreshOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = accountIdOf(id);
    const result = await unwrap(
      deps.client.accounts[":id"].refresh.$post({
        param: { id: accountId },
        json: { force: options.force ?? false },
      }),
      accountRefreshResponseSchema,
    ).catch((error: unknown) => {
      if (error instanceof ApiCallError && error.code === "ACCOUNT_NOT_CONNECTED") {
        throw new CliError(
          "ACCOUNT_NOT_CONNECTED",
          error.apiMessage ?? error.message,
          "Reconéctala con agentsales accounts connect",
        );
      }
      throw error;
    });
    const { account } = result;
    const expiry =
      account.tokenExpiresAt === null ? "" : ` · vence ${formatDateTime(account.tokenExpiresAt)}`;
    if (result.outcome === "refreshed") {
      deps.print(`${c.green("✓")} Acceso de ${account.displayName} renovado${expiry}`);
      return 0;
    }
    const mercadoLibre = account.platform === "portal_inmobiliario";
    if (result.outcome === "skipped") {
      if (result.refreshableAt === null) {
        deps.print(
          `Sin cambios: el acceso de ${account.displayName} no vence, así que no se renueva`,
        );
        return 0;
      }
      const when = formatDateTime(result.refreshableAt);
      deps.print(
        result.reason === "too_recent"
          ? `Sin cambios: ${account.displayName} se renovó o conectó hace menos de 24 h; se puede desde ${when}`
          : mercadoLibre
            ? `Sin cambios: ${account.displayName} se renovó o conectó hace menos de ${MERCADOLIBRE_REFRESH_AGE_MS / DAY_MS} días; toca desde ${when}. Usa --force para renovarlo igual`
            : `Sin cambios: a ${account.displayName} le quedan más de 30 días${expiry}. Usa --force para renovarlo igual`,
      );
      return 0;
    }
    const platformName = mercadoLibre ? "Mercado Libre" : "Instagram";
    deps.printError(
      c.red(
        result.reason === "token_expired"
          ? `✗ El acceso de ${account.displayName} ya había vencido: la cuenta quedó vencida`
          : `✗ ${platformName} rechazó el acceso de ${account.displayName}: la cuenta quedó vencida`,
      ),
    );
    deps.printError(c.dim("→ Reconéctala con agentsales accounts connect"));
    return 1;
  });
}

export type ModeOptions = { yes?: boolean };

/**
 * `agentsales accounts mode <id> manual|api [--yes]` (F9-T15, ADR-0029 punto 9; administrador): cómo
 * publica una cuenta de una red de contenido de marca. `manual` deja el texto y los medios listos y
 * se publica a mano; `api` publica sola a la hora programada. Pasar a `api` pregunta antes (salvo
 * `--yes`): en LinkedIn, solo cuando S2 y S3 estén resueltas (spec F9 §4.8).
 */
export function runMode(deps: AccountsDeps, id: string, mode: string, options: ModeOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = accountIdOf(id);
    const wanted = mode.trim().toLowerCase();
    if (wanted !== "manual" && wanted !== "api") {
      throw new CliError("MODE_INVALID", `El modo es manual o api: "${mode}"`);
    }
    if (wanted === "api" && !options.yes) {
      const confirmed = await deps.confirm(
        "¿Publicar por API? La cuenta publicará sola a la hora programada, sin tu clic. En LinkedIn hazlo solo con S2 y S3 resueltas (spec F9 §4.8).",
      );
      if (!confirmed) {
        deps.printError(c.yellow("No se cambió el modo: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const { account, changed } = await unwrap(
      deps.client.accounts[":id"].mode.$post({
        param: { id: accountId },
        json: { mode: wanted },
      }),
      accountModeResponseSchema,
    );
    const text = wanted === "manual" ? "a mano" : "por API";
    deps.print(
      changed
        ? `${c.green("✓")} ${account.displayName} (${PLATFORM_TEXT[account.platform] ?? account.platform}) publica ${text}`
        : `Sin cambios: ${account.displayName} (${PLATFORM_TEXT[account.platform] ?? account.platform}) ya publicaba ${text}`,
    );
    return 0;
  });
}

export type YouTubePrivacyOptions = { yes?: boolean };

/** Las privacidades de YouTube, como las ve el operador. */
const YOUTUBE_PRIVACY_TEXT: Readonly<Record<YouTubePrivacy, string>> = {
  public: "públicos",
  unlisted: "no listados",
  private: "privados",
};

/**
 * `agentsales accounts youtube-privacy <id> public|unlisted|private [--yes]` (F9.8, ADR-0045 punto
 * 5; administrador): con qué privacidad suben los videos de una cuenta de YouTube. Pregunta antes de
 * `public` (salvo `--yes`): hazlo después de la prueba E3. No cambia los videos ya subidos.
 */
export function runYouTubePrivacy(
  deps: AccountsDeps,
  id: string,
  privacy: string,
  options: YouTubePrivacyOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = accountIdOf(id);
    const wanted = privacy.trim().toLowerCase();
    if (!(YOUTUBE_PRIVACY_STATUSES as readonly string[]).includes(wanted)) {
      throw new CliError(
        "PRIVACY_INVALID",
        `La privacidad es public, unlisted o private: "${privacy}"`,
      );
    }
    const target = wanted as YouTubePrivacy;
    if (target === "public" && !options.yes) {
      const confirmed = await deps.confirm(
        "¿Subir los videos públicos? Desde ahora cada video de esta cuenta saldrá visible para todos. Hazlo solo después de la prueba E3 (docs/integraciones/youtube.md).",
      );
      if (!confirmed) {
        deps.printError(
          c.yellow("No se cambió la privacidad: confirma en la terminal o usa --yes"),
        );
        return 1;
      }
    }
    const { account, changed } = await unwrap(
      deps.client.accounts[":id"]["youtube-privacy"].$post({
        param: { id: accountId },
        json: { privacy: target },
      }),
      accountModeResponseSchema,
    );
    const text = YOUTUBE_PRIVACY_TEXT[target];
    deps.print(
      changed
        ? `${c.green("✓")} Los videos de ${account.displayName} (YouTube) suben ${text}`
        : `Sin cambios: los videos de ${account.displayName} (YouTube) ya subían ${text}`,
    );
    return 0;
  });
}

export type DisconnectOptions = { yes?: boolean };

/** El id de una cuenta: un uuid, como lo muestra `agentsales accounts`. */
function accountIdOf(id: string): string {
  const accountId = id.trim();
  if (!z.uuid().safeParse(accountId).success) {
    throw new CliError(
      "ACCOUNT_ID_INVALID",
      `"${id}" no es el id de una cuenta`,
      "Mira los ids con agentsales accounts",
    );
  }
  return accountId;
}

/**
 * `agentsales accounts disconnect <id> [--yes]` (spec F3 §4.6, F5 §4.2 y §4.12): pregunta antes
 * (salvo `--yes`) y desconecta. En Marketplace además borra el perfil de Chromium con la sesión de
 * Facebook (lo hace el worker); con una publicación esperando el clic final, la API lo impide
 * (`MANUAL_CONFIRM_PENDING`) y aquí se dicen los dos comandos para cerrarla.
 */
export function runDisconnect(deps: AccountsDeps, id: string, options: DisconnectOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = accountIdOf(id);
    const { accounts, connect } = await unwrap(
      deps.client.accounts.$get({ query: {} }),
      accountListResponseSchema,
    );
    const account = accounts.find((item) => item.id === accountId);
    if (account === undefined) {
      throw new CliError(
        "ACCOUNT_NOT_FOUND",
        `No existe la cuenta ${accountId}`,
        "Mira los ids con agentsales accounts",
      );
    }
    const marketplace = account.platform === "fb_marketplace";
    if (!options.yes) {
      const confirmed = await deps.confirm(
        `¿Desconectar ${account.displayName} (${PLATFORM_TEXT[account.platform] ?? account.platform})? ${accountDisconnectText(account.platform, account.marketplaceMode, connect.marketplace.automation)}`,
      );
      if (!confirmed) {
        deps.printError(c.yellow("No se desconectó: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const { account: disconnected } = await unwrap(
      deps.client.accounts[":id"].disconnect.$post({
        param: { id: accountId },
        json: { confirmed: true },
      }),
      accountResponseSchema,
    ).catch((error: unknown) => {
      if (!(error instanceof ApiCallError)) throw error;
      const message = error.apiMessage ?? error.message;
      if (error.code === "MANUAL_CONFIRM_PENDING") {
        throw new CliError(error.code, message, manualConfirmHint(error.publicationId));
      }
      const hints: Record<string, string> = {
        PUBLICATION_IN_PROGRESS:
          "Espera a que termine de llenarse el formulario y vuelve a intentarlo",
        MARKETPLACE_PROFILE_ACTION_PENDING: "Espera un momento y vuelve a intentarlo",
      };
      const hint = error.code === undefined ? undefined : hints[error.code];
      if (hint === undefined) throw error;
      throw new CliError(error.code ?? "API_ERROR", message, hint);
    });
    deps.print(`${c.green("✓")} Desconectada ${disconnected.displayName}`);
    if (marketplace) {
      deps.print(
        c.dim(
          "  El worker borra el perfil de Chromium. La sesión sigue abierta en Facebook: ciérrala allá si quieres",
        ),
      );
    }
    return 0;
  });
}

export function register(program: Command, ctx: CliContext): void {
  const deps = (): AccountsDeps => ({
    ...ctx,
    client: ctx.api(),
    now: () => new Date(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    clock: () => performance.now(),
  });
  const accounts = program
    .command("accounts")
    .description(
      "Cuentas conectadas (Instagram, Mercado Libre, Marketplace, Discord, LinkedIn, X, TikTok y YouTube): estado, vencimiento y cómo conectar las que faltan",
    )
    .action(() => exitWith(() => runAccounts(deps())));
  accounts
    .command("connect")
    .description(
      "Conecta una cuenta: Instagram con el token de Generate token (o su OAuth con HTTPS); Mercado Libre con el enlace y la dirección de vuelta pegada; Marketplace iniciando sesión en una ventana de Chromium; Discord con la URL del webhook pegada (--webhook-stdin); LinkedIn, X, TikTok y YouTube (solo marcas propias) con su OAuth en el navegador donde tienes el panel abierto. Si a la API le falta la app de una red, dice qué variable anotar en .env (docs/08-guia-operador.md)",
    )
    .argument(
      "<canal>",
      "instagram, mercadolibre, marketplace, discord, linkedin, x, tiktok o youtube",
    )
    .addHelpText(
      "after",
      `
Ejemplos:
  pbpaste | pnpm -s cli accounts connect discord --broker agentpey --webhook-stdin
  pnpm -s cli accounts connect linkedin --broker vinny   (queda a mano: accounts mode <id> api, con S2 y S3)
  pnpm -s cli accounts connect x --broker agentpey       (tope de gasto: accounts spend-limit <id> <dólares>)
  pnpm -s cli accounts connect tiktok --broker agentpey  (el video llega como borrador a la app)
  pnpm -s cli accounts connect youtube --broker agentpey (solo marcas propias; sube no listado)
  pnpm -s cli accounts connect instagram --broker agentpey --manual --handle agentpey  (a mano, sin token; solo marcas)`,
    )
    .option("--broker <slug>", "corredor de la cuenta")
    .option(
      "--label <nombre>",
      "Marketplace: el nombre de la cuenta (por defecto, Facebook de <corredor>)",
    )
    .option(
      "--manual",
      "Marketplace a mano (el corredor publica él mismo, sin abrir Facebook en este Mac) o Instagram a mano de una marca (con --handle)",
    )
    .option("--handle <usuario>", "Instagram a mano: el usuario de la cuenta, con o sin @")
    .option(
      "--token-stdin",
      "Instagram: lee el token largo desde la entrada estándar (pbpaste | …)",
    )
    .option(
      "--url-stdin",
      "Mercado Libre: lee la dirección de vuelta desde la entrada estándar (pbpaste | …)",
    )
    .option(
      "--webhook-stdin",
      "Discord: lee la URL del webhook del canal desde la entrada estándar (pbpaste | …)",
    )
    .option(
      "--respuestas",
      "Instagram por OAuth: pide también los permisos de comentarios y mensajes (respuestas automáticas, F13)",
    )
    .action((platform: string, options: ConnectOptions) =>
      exitWith(() => runConnect(deps(), platform, options)),
    );
  // F13 etapa 2: las respuestas automáticas de Instagram de una cuenta (administrador).
  registerAccountReplies(accounts, ctx);
  // X (F9-T16): el tope de gasto del mes de una cuenta (administrador).
  accounts
    .command("spend-limit")
    .description(
      "X: fija el tope de gasto del mes de la cuenta, en dólares (por defecto 10; pasado el tope no se publica)",
    )
    .argument("<id>", "id de la cuenta de X (agentsales accounts)")
    .argument("<dolares>", "el tope en dólares, por ejemplo 10 o 2,5")
    .action((id: string, amount: string) => exitWith(() => runSpendLimit(deps(), id, amount)));
  accounts
    .command("refresh")
    .description(
      "Renueva el acceso de una cuenta (--force sin esperar: 30 días en Instagram, 7 en Mercado Libre)",
    )
    .argument("<id>", "id de la cuenta (agentsales accounts)")
    .option("--force", "renueva aunque no toque todavía (en Instagram, nunca antes de 24 h)")
    .action((id: string, options: RefreshOptions) =>
      exitWith(() => runRefresh(deps(), id, options)),
    );
  accounts
    .command("mode")
    .description(
      "Cómo publica una cuenta de LinkedIn, X, Discord, TikTok o YouTube: manual (deja el texto listo) o api (pregunta antes de api)",
    )
    .argument("<id>", "id de la cuenta (agentsales accounts)")
    .argument("<modo>", "manual o api")
    .option("--yes", "no pide confirmación al pasar a api")
    .action((id: string, mode: string, options: ModeOptions) =>
      exitWith(() => runMode(deps(), id, mode, options)),
    );
  // F9.8: la privacidad de los videos de una cuenta de YouTube (administrador).
  accounts
    .command("youtube-privacy")
    .description(
      "YouTube: con qué privacidad suben los videos de la cuenta (public, unlisted o private; pregunta antes de public)",
    )
    .argument("<id>", "id de la cuenta de YouTube (agentsales accounts)")
    .argument("<privacidad>", "public, unlisted o private")
    .option("--yes", "no pide confirmación al pasar a public")
    .action((id: string, privacy: string, options: YouTubePrivacyOptions) =>
      exitWith(() => runYouTubePrivacy(deps(), id, privacy, options)),
    );
  accounts
    .command("disconnect")
    .description(
      "Desconecta una cuenta (pide confirmación; en Marketplace borra el perfil de Chromium con la sesión)",
    )
    .argument("<id>", "id de la cuenta (agentsales accounts)")
    .option("--yes", "no pide confirmación")
    .action((id: string, options: DisconnectOptions) =>
      exitWith(() => runDisconnect(deps(), id, options)),
    );
}
