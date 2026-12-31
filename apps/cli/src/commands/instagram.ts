import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type AccountRepliesResponse,
  accountRepliesResponseSchema,
  type IgConversationView,
  type IgKeywordListResponse,
  type IgMessageView,
  igConversationDetailResponseSchema,
  igConversationListResponseSchema,
  igConversationResponseSchema,
  igKeywordListResponseSchema,
  igMessageListResponseSchema,
  igSimulateResponseSchema,
} from "@agentsales/api/contracts";
import {
  formatChileTime,
  IG_KIND_TEXT,
  IG_MESSAGE_STATUSES,
  IG_SKIP_TEXT,
  IG_STATUS_TEXT,
  type IgMessageStatus,
} from "@agentsales/core";
import type { Command } from "commander";
import { z } from "zod";
import { type ApiClient, unwrap } from "../api-client.js";
import type { Colors } from "../colors.js";
import { type CliContext, exitWith, type Terminal } from "../context.js";
import { CliError, guarded, type Io, renderTable } from "../output.js";
import { brandOf } from "./brand.js";
import { fetchBrokers, resolveListingId } from "./shared.js";

// Respuestas en Instagram desde la terminal (spec F13 §7.4.2, T13): la palabra clave de una
// propiedad, las respuestas de una cuenta (administrador), el registro del día, las conversaciones
// que esperan al corredor, devolverlas y la simulación para probar y para la demo.

export type InstagramDeps = Io &
  Pick<Terminal, "confirm"> & {
    client: ApiClient;
    /** Base de las rutas relativas de `--text-file` (`INIT_CWD`). */
    cwd: string;
    sleep: (ms: number) => Promise<void>;
  };

const NONE_WORDS: ReadonlySet<string> = new Set(["ninguna", "ninguno"]);
const isNone = (value: string) => NONE_WORDS.has(value.trim().toLowerCase());

function paintStatus(status: IgMessageStatus, c: Colors): string {
  const text = IG_STATUS_TEXT[status];
  if (status === "sent") return c.green(text);
  if (status === "failed" || status === "outcome_unknown") return c.red(text);
  if (status === "skipped" || status === "simulated") return c.dim(text);
  return text;
}

/** El id de un post o reel: el número de Meta, o el del enlace (`/p/<código>/` o `/reel/…`). */
export function mediaIdOf(value: string): string {
  const text = value.trim();
  const link = /instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/([A-Za-z0-9_-]+)/.exec(text);
  if (link?.[1] !== undefined) {
    throw new CliError(
      "IG_MEDIA_ID_INVALID",
      "El enlace del post no sirve: Meta pide el id numérico del medio",
      "Míralo en el registro (agentsales ig messages, columna Post) o en la publicación de AgentSales",
    );
  }
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(text)) {
    throw new CliError("IG_MEDIA_ID_INVALID", `"${value}" no es el id de un post`);
  }
  return text;
}

function renderKeywords(label: string, body: IgKeywordListResponse, c: Colors): string {
  const lines = [c.bold(`Respuestas en Instagram · ${label}`)];
  if (body.keywords.length === 0) {
    lines.push("  Sin palabra clave.");
  }
  for (const { trigger, preview, counts } of body.keywords) {
    const account = body.accounts.find((a) => a.id === trigger.accountId);
    lines.push(
      `  ${c.bold(trigger.keyword.toUpperCase())} en ${account?.displayName ?? trigger.accountId} · ${trigger.enabled ? c.green("encendida") : c.yellow("apagada")}`,
      `    Posts: ${trigger.mediaExternalId ?? "todos los de la cuenta"}`,
      `    Respuestas: ${counts.replied} enviadas · ${counts.simulated} simuladas · ${counts.skipped} saltadas`,
      `    Vista previa: ${preview}`,
    );
    if (account !== undefined && !account.repliesEnabled) {
      lines.push(
        c.dim(
          "    La cuenta tiene las respuestas apagadas: se anota todo, pero sin la consulta de cada 2 minutos",
        ),
      );
    }
  }
  if (body.accounts.length === 0) {
    lines.push(c.yellow("  El corredor no tiene una cuenta de Instagram conectada por la API."));
  }
  return lines.join("\n");
}

export type ListingKeywordOptions = {
  broker?: string;
  account?: string;
  media?: string;
  textFile?: string;
  on?: boolean;
  off?: boolean;
  yes?: boolean;
  json?: boolean;
};

/**
 * `agentsales listing keyword <propiedad> [<PALABRA>|ninguna] [--account <id>] [--media <id>|todos]
 * [--text-file <archivo>|ninguno] [--on|--off]` (F13-T13): sin palabra muestra el estado; con una,
 * la guarda (nace apagada; `--on` la enciende y pregunta antes); `ninguna` la quita.
 */
export function runListingKeyword(
  deps: InstagramDeps,
  ref: string,
  word: string | undefined,
  options: ListingKeywordOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    if (options.on && options.off) {
      throw new CliError("OPTION_CONFLICT", "Usa --on o --off, no las dos");
    }
    const brokers = await fetchBrokers(deps.client);
    const label = ref.trim();
    const id = await resolveListingId(deps.client, label, brokers, options.broker);
    const current = await unwrap(
      deps.client.listings[":id"]["instagram-keyword"].$get({ param: { id } }),
      igKeywordListResponseSchema,
    );
    const show = (body: IgKeywordListResponse) =>
      deps.print(options.json ? JSON.stringify(body, null, 2) : renderKeywords(label, body, c));
    if (word === undefined && !options.on && !options.off && options.textFile === undefined) {
      show(current);
      return 0;
    }
    const accountId =
      options.account?.trim() ??
      (current.accounts.length === 1 ? current.accounts[0]?.id : undefined);
    if (word !== undefined && isNone(word)) {
      const body = await unwrap(
        deps.client.listings[":id"]["instagram-keyword"].$delete({
          param: { id },
          query: accountId === undefined ? {} : { account: accountId },
        }),
        igKeywordListResponseSchema,
      );
      deps.print(`${c.green("✓")} Palabra quitada de ${label}`);
      show(body);
      return 0;
    }
    if (accountId === undefined) {
      throw new CliError(
        "ACCOUNT_REQUIRED",
        current.accounts.length === 0
          ? "El corredor no tiene una cuenta de Instagram conectada por la API"
          : "Indica la cuenta con --account <id>",
        current.accounts.map((a) => `${a.id}  ${a.displayName}`).join("\n") || undefined,
      );
    }
    const existing = current.keywords.find((k) => k.trigger.accountId === accountId);
    const keyword = word ?? existing?.trigger.keyword;
    if (keyword === undefined) {
      throw new CliError("IG_KEYWORD_REQUIRED", "Falta la palabra clave (por ejemplo CASA)");
    }
    let replyText: string | null | undefined;
    if (options.textFile !== undefined) {
      replyText = isNone(options.textFile)
        ? null
        : (await readFile(resolve(deps.cwd, options.textFile), "utf8")).trim();
    }
    const enabled = options.on ? true : options.off ? false : (existing?.trigger.enabled ?? false);
    if (enabled && !(existing?.trigger.enabled ?? false) && !options.yes) {
      const ok = await deps.confirm(
        `¿Encender la palabra ${keyword.toUpperCase()} de ${label}? Quien la comente recibirá un mensaje privado con el enlace (en simulación, se anota sin mandar)`,
      );
      if (!ok) {
        deps.printError(c.yellow("No se cambió nada: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const body = await unwrap(
      deps.client.listings[":id"]["instagram-keyword"].$put({
        param: { id },
        json: {
          accountId,
          keyword,
          enabled,
          ...(options.media === undefined
            ? {}
            : {
                mediaExternalId:
                  isNone(options.media) || options.media.trim().toLowerCase() === "todos"
                    ? null
                    : mediaIdOf(options.media),
              }),
          ...(replyText === undefined ? {} : { replyText }),
        },
      }),
      igKeywordListResponseSchema,
    );
    if (!options.json) deps.print(`${c.green("✓")} Palabra de ${label} guardada`);
    show(body);
    return 0;
  });
}

function renderReplies(body: AccountRepliesResponse, c: Colors): string {
  const lines = [
    c.bold("Respuestas en Instagram de la cuenta"),
    `  Estado:       ${body.repliesEnabled ? c.green("encendidas") : c.yellow("apagadas")}`,
    `  Tope diario:  ${body.dailyCap} mensajes automáticos`,
    `  Firma:        ${body.signature ?? "(el nombre del corredor)"}`,
    `  Interesados:  ${body.leadsEnabled ? "se anotan como leads" : "no se anotan (revisión legal pendiente)"}`,
  ];
  if (body.missingScopes.length > 0) {
    lines.push(
      c.yellow(`  Faltan permisos en el token: ${body.missingScopes.join(", ")}`),
      c.dim(
        "  → agentsales accounts connect instagram --broker <slug> --respuestas (reconecta pidiendo los permisos)",
      ),
    );
  }
  lines.push(
    c.dim(
      "  Un mensaje sale de verdad solo con el servidor en vivo, la marca encendida y estas respuestas encendidas",
    ),
  );
  return lines.join("\n");
}

export type AccountRepliesOptions = {
  subscribe?: boolean;
  cap?: string;
  leads?: string;
  firma?: string;
  yes?: boolean;
  json?: boolean;
};

const ON_OFF = z.enum(["on", "off"]);

/**
 * `agentsales accounts replies <id> [on|off] [--cap N] [--leads on|off] [--firma <nombre>|ninguna]`
 * (F13-T13, solo el administrador): sin cambios muestra el estado; cambiar pregunta siempre
 * (`--yes` no pregunta).
 */
export function runAccountReplies(
  deps: InstagramDeps,
  id: string,
  state: string | undefined,
  options: AccountRepliesOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const accountId = id.trim();
    if (!z.uuid().safeParse(accountId).success) {
      throw new CliError(
        "ACCOUNT_ID_INVALID",
        `"${id}" no es el id de una cuenta`,
        "Mira los ids con agentsales accounts",
      );
    }
    const word = state === undefined ? undefined : ON_OFF.safeParse(state.trim().toLowerCase());
    if (word !== undefined && !word.success) {
      throw new CliError("REPLIES_STATE_INVALID", `Usa on u off: "${state}"`);
    }
    const leads =
      options.leads === undefined
        ? undefined
        : ON_OFF.safeParse(options.leads.trim().toLowerCase());
    if (leads !== undefined && !leads.success) {
      throw new CliError("REPLIES_LEADS_INVALID", `--leads va con on u off: "${options.leads}"`);
    }
    const cap = options.cap === undefined ? undefined : Number(options.cap);
    if (cap !== undefined && (!Number.isInteger(cap) || cap < 1 || cap > 200)) {
      throw new CliError("IG_DAILY_CAP_INVALID", "--cap es un número entero de 1 a 200");
    }
    if (options.subscribe) {
      // F13-T15: suscribe la cuenta a los avisos del webhook (lo pide el operador; no publica).
      if (!options.yes) {
        const ok = await deps.confirm(
          "¿Suscribir la cuenta a los avisos de comentarios y mensajes de Meta (webhook)? Antes configura la URL y el token en el panel de Meta",
        );
        if (!ok) {
          deps.printError(c.yellow("No se cambió nada: confirma en la terminal o usa --yes"));
          return 1;
        }
      }
      await unwrap(
        deps.client.accounts[":id"].replies.subscribe.$post({ param: { id: accountId } }),
        accountRepliesResponseSchema,
      );
      deps.print(`${c.green("✓")} Cuenta suscrita a comentarios y mensajes del webhook`);
      return 0;
    }
    const current = await unwrap(
      deps.client.accounts[":id"].replies.$get({ param: { id: accountId } }),
      accountRepliesResponseSchema,
    );
    const changes =
      word !== undefined || leads !== undefined || cap !== undefined || options.firma !== undefined;
    if (!changes) {
      deps.print(options.json ? JSON.stringify(current, null, 2) : renderReplies(current, c));
      return 0;
    }
    const enabled = word === undefined ? current.repliesEnabled : word.data === "on";
    if (!options.yes) {
      const question =
        enabled && !current.repliesEnabled
          ? "¿Encender las respuestas automáticas de esta cuenta? Con el servidor en vivo y la marca encendida, responderán de verdad a comentarios y mensajes"
          : leads?.data === "on" && !current.leadsEnabled
            ? "¿Anotar como interesado a quien comente la palabra? Antes de encenderlo, la revisión del abogado (spec F13, D27)"
            : "¿Cambiar las respuestas de esta cuenta?";
      if (!(await deps.confirm(question))) {
        deps.printError(c.yellow("No se cambió nada: confirma en la terminal o usa --yes"));
        return 1;
      }
    }
    const body = await unwrap(
      deps.client.accounts[":id"].replies.$put({
        param: { id: accountId },
        json: {
          enabled,
          ...(cap === undefined ? {} : { dailyCap: cap }),
          ...(leads === undefined ? {} : { leadsEnabled: leads.data === "on" }),
          ...(options.firma === undefined
            ? {}
            : { signature: isNone(options.firma) ? null : options.firma.trim() }),
        },
      }),
      accountRepliesResponseSchema,
    );
    if (!options.json) deps.print(`${c.green("✓")} Respuestas de la cuenta guardadas`);
    deps.print(options.json ? JSON.stringify(body, null, 2) : renderReplies(body, c));
    return 0;
  });
}

const timeOf = (date: Date) => formatChileTime(date).slice(11, 16);

function messageRow(m: IgMessageView, c: Colors): string[] {
  const why = m.skipReason === null ? "" : IG_SKIP_TEXT[m.skipReason];
  return [
    timeOf(m.createdAt),
    m.direction === "in" ? "←" : "→",
    IG_KIND_TEXT[m.kind],
    paintStatus(m.status, c),
    m.direction === "out" ? (m.textOut ?? "") : why,
  ];
}

export type IgMessagesOptions = { broker?: string; day?: string; status?: string; json?: boolean };

/** `agentsales ig messages [--broker] [--day AAAA-MM-DD] [--status] [--json]`: el registro del día. */
export function runIgMessages(deps: InstagramDeps, options: IgMessagesOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    if (options.day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(options.day)) {
      throw new CliError("DAY_INVALID", "--day va como AAAA-MM-DD");
    }
    const status = options.status;
    if (status !== undefined && !(IG_MESSAGE_STATUSES as readonly string[]).includes(status)) {
      throw new CliError(
        "IG_STATUS_INVALID",
        `Estado desconocido: "${status}"`,
        `Los estados: ${IG_MESSAGE_STATUSES.join(", ")}`,
      );
    }
    const broker = await brandOf(deps.client, options.broker);
    const body = await unwrap(
      deps.client.brokers[":id"].instagram.messages.$get({
        param: { id: broker.id },
        query: {
          ...(options.day === undefined ? {} : { day: options.day }),
          ...(status === undefined ? {} : { status: status as IgMessageStatus }),
          limit: "200",
        },
      }),
      igMessageListResponseSchema,
    );
    if (options.json) {
      deps.print(JSON.stringify(body, null, 2));
      return 0;
    }
    if (body.messages.length === 0) {
      deps.print(`Sin mensajes de Instagram el ${body.day}.`);
      return 0;
    }
    deps.print(c.bold(`Instagram · ${broker.slug} · ${body.day} (hora de Chile)`));
    deps.print(
      renderTable(
        ["Hora", "", "Qué", "Estado", "Texto o motivo"],
        [...body.messages].reverse().map((m) => messageRow(m, c)),
        c,
      ),
    );
    deps.print(
      c.dim("→ Lo que escribió la persona: agentsales ig show <id_conversación> (dato personal)"),
    );
    return 0;
  });
}

function conversationRow(conversation: IgConversationView, c: Colors): string[] {
  return [
    conversation.id,
    conversation.username === null ? "—" : `@${conversation.username}`,
    conversation.state === "human" ? c.yellow("para ti") : "automática",
    conversation.lastInboundAt === null ? "—" : formatChileTime(conversation.lastInboundAt),
  ];
}

export type IgConversationsOptions = { broker?: string; all?: boolean; json?: boolean };

/** `agentsales ig conversations [--broker] [--all]`: las que esperan al corredor (o todas). */
export function runIgConversations(deps: InstagramDeps, options: IgConversationsOptions = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const broker = await brandOf(deps.client, options.broker);
    const { conversations } = await unwrap(
      deps.client.brokers[":id"].instagram.conversations.$get({
        param: { id: broker.id },
        query: options.all ? { limit: "50" } : { state: "human", limit: "50" },
      }),
      igConversationListResponseSchema,
    );
    if (options.json) {
      deps.print(JSON.stringify(conversations, null, 2));
      return 0;
    }
    if (conversations.length === 0) {
      deps.print(options.all ? "Sin conversaciones." : "Ninguna conversación espera por ti.");
      return 0;
    }
    deps.print(
      renderTable(
        ["Id", "Usuario", "Estado", "Último mensaje"],
        conversations.map((conversation) => conversationRow(conversation, c)),
        c,
      ),
    );
    deps.print(
      c.dim(
        "→ Respóndele desde la app de Instagram; para volver a las respuestas automáticas: agentsales ig return <id>",
      ),
    );
    return 0;
  });
}

/** `agentsales ig show <id_conversación>`: la conversación con lo que escribió la persona. */
export function runIgShow(deps: InstagramDeps, id: string, options: { json?: boolean } = {}) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const body = await unwrap(
      deps.client.instagram.conversations[":id"].$get({ param: { id: id.trim() } }),
      igConversationDetailResponseSchema,
    );
    if (options.json) {
      deps.print(JSON.stringify(body, null, 2));
      return 0;
    }
    const { conversation } = body;
    deps.print(
      `${c.bold(conversation.username === null ? "(sin usuario)" : `@${conversation.username}`)} · ${conversation.state === "human" ? c.yellow("para ti") : "automática"}`,
    );
    for (const m of [...body.messages].reverse()) {
      const text =
        m.direction === "in" ? (m.textIn ?? c.dim("(texto borrado)")) : (m.textOut ?? "");
      deps.print(
        `  ${formatChileTime(m.createdAt)} ${m.direction === "in" ? "←" : "→"} ${IG_KIND_TEXT[m.kind]} · ${paintStatus(m.status, c)}${m.skipReason === null ? "" : ` (${IG_SKIP_TEXT[m.skipReason]})`}`,
      );
      if (text !== "") deps.print(`      ${text}`);
    }
    return 0;
  });
}

/** `agentsales ig return <id_conversación>`: vuelve a las respuestas automáticas. */
export function runIgReturn(deps: InstagramDeps, id: string) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const { conversation } = await unwrap(
      deps.client.instagram.conversations[":id"].return.$post({ param: { id: id.trim() } }),
      igConversationResponseSchema,
    );
    deps.print(
      `${c.green("✓")} La conversación${conversation.username === null ? "" : ` con @${conversation.username}`} vuelve a las respuestas automáticas`,
    );
    return 0;
  });
}

export type IgSimulateOptions = { broker?: string; media?: string; noWait?: boolean };

/** Cuánto espera `ig simulate` a que el worker procese el evento. */
const SIMULATE_WAIT_MS = 60_000;
const SIMULATE_POLL_MS = 2_000;

/**
 * `agentsales ig simulate --broker <slug> comment|dm "<texto>"` (F13-T13): un evento inventado,
 * siempre simulado (con la marca en vivo, la API se niega). Espera a que el worker lo procese y
 * muestra lo que se habría mandado.
 */
export function runIgSimulate(
  deps: InstagramDeps,
  kind: string,
  text: string,
  options: IgSimulateOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const which = kind.trim().toLowerCase();
    if (which !== "comment" && which !== "dm") {
      throw new CliError("IG_SIMULATE_KIND_INVALID", `Usa comment o dm: "${kind}"`);
    }
    const broker = await brandOf(deps.client, options.broker);
    const { messageId } = await unwrap(
      deps.client.brokers[":id"].instagram.simulate.$post({
        param: { id: broker.id },
        json: {
          kind: which,
          text,
          ...(options.media === undefined ? {} : { mediaExternalId: mediaIdOf(options.media) }),
        },
      }),
      igSimulateResponseSchema,
    );
    if (messageId === null) {
      deps.print(
        c.yellow(
          "El comentario no calza con ninguna palabra clave de la cuenta: no se guarda ni se responde",
        ),
      );
      return 0;
    }
    deps.print(
      `${c.green("✓")} Evento simulado (${which === "comment" ? "comentario" : "mensaje"})`,
    );
    if (options.noWait) {
      deps.print(c.dim("→ Míralo con: agentsales ig messages"));
      return 0;
    }
    for (let waited = 0; waited <= SIMULATE_WAIT_MS; waited += SIMULATE_POLL_MS) {
      const { messages } = await unwrap(
        deps.client.brokers[":id"].instagram.messages.$get({
          param: { id: broker.id },
          query: { limit: "200" },
        }),
        igMessageListResponseSchema,
      );
      const inbound = messages.find((m) => m.id === messageId);
      if (inbound !== undefined && inbound.status !== "received") {
        const reply = messages.find((m) => m.replyToId === messageId);
        if (reply !== undefined) {
          deps.print(`  ${IG_KIND_TEXT[reply.kind]} · ${paintStatus(reply.status, c)}:`);
          deps.print(`  ${reply.textOut ?? ""}`);
        } else if (inbound.skipReason !== null) {
          deps.print(`  Saltado: ${IG_SKIP_TEXT[inbound.skipReason]}`);
        } else {
          deps.print("  Procesado sin respuesta (la conversación ya había pasado a ti)");
        }
        return 0;
      }
      await deps.sleep(SIMULATE_POLL_MS);
    }
    deps.printError(
      c.yellow(
        "El worker no lo procesó en un minuto: ¿está corriendo? Míralo después con ig messages",
      ),
    );
    return 1;
  });
}

const deps = (ctx: CliContext): InstagramDeps => ({
  ...ctx,
  client: ctx.api(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
});

/** `listing keyword` (lo registra `listing.ts`, que es dueño del comando `listing`). */
export function registerListingKeyword(listing: Command, ctx: CliContext): void {
  listing
    .command("keyword")
    .description(
      "La palabra clave de Instagram de la propiedad: quien la comente recibe por privado el enlace de la página (sin palabra, muestra el estado)",
    )
    .argument("<propiedad>", "id_propiedad del Excel, o el id del aviso")
    .argument("[palabra]", "la palabra (CASA, HUELQUEN) o ninguna para quitarla")
    .option("--account <id>", "la cuenta de Instagram (si el corredor tiene más de una)")
    .option("--media <id>", "solo un post o reel (su id), o todos")
    .option("--text-file <archivo>", "texto propio con {titulo} y {enlace}, o ninguno")
    .option("--on", "la enciende (pregunta antes)")
    .option("--off", "la apaga")
    .option("--broker <slug>", "corredor, si el id_propiedad está en más de uno")
    .option("--yes", "no pide confirmación al encender")
    .option("--json", "salida en JSON")
    .action(
      (ref: string, word: string | undefined, _options: ListingKeywordOptions, command: Command) =>
        exitWith(() =>
          runListingKeyword(deps(ctx), ref, word, command.optsWithGlobals<ListingKeywordOptions>()),
        ),
    );
}

/** `accounts replies` (lo registra `accounts.ts`). */
export function registerAccountReplies(accounts: Command, ctx: CliContext): void {
  accounts
    .command("replies")
    .description(
      "Las respuestas automáticas de Instagram de una cuenta (administrador): on|off, tope diario, firma e interesados",
    )
    .argument("<id>", "id de la cuenta de Instagram (agentsales accounts)")
    .argument("[estado]", "on u off")
    .option("--cap <n>", "tope de mensajes automáticos al día (1 a 200; por defecto 30)")
    .option("--firma <nombre>", "con qué nombre firma «te paso con…» (o ninguna)")
    .option("--leads <on|off>", "anotar como interesado a quien comente (revisión legal antes)")
    .option(
      "--subscribe",
      "suscribe la cuenta a los avisos del webhook de Meta (comentarios y mensajes)",
    )
    .option("--yes", "no pide confirmación")
    .option("--json", "salida en JSON")
    .action((id: string, state: string | undefined, options: AccountRepliesOptions) =>
      exitWith(() => runAccountReplies(deps(ctx), id, state, options)),
    );
}

export function register(program: Command, ctx: CliContext): void {
  const ig = program
    .command("ig")
    .description(
      "Respuestas en Instagram: el registro del día, las conversaciones que esperan por ti y la simulación",
    );
  ig.command("messages")
    .description("El registro del día: lo que llegó y lo que se mandó (o se habría mandado)")
    .option("--broker <slug>", "el corredor (si ves más de uno)")
    .option("--day <AAAA-MM-DD>", "el día (por defecto, hoy en Chile)")
    .option("--status <estado>", "solo un estado")
    .option("--json", "salida en JSON")
    .action((options: IgMessagesOptions) => exitWith(() => runIgMessages(deps(ctx), options)));
  ig.command("conversations")
    .description("Las conversaciones que pasaron a ti (con --all, todas)")
    .option("--broker <slug>", "el corredor (si ves más de uno)")
    .option("--all", "todas, no solo las que esperan por ti")
    .option("--json", "salida en JSON")
    .action((options: IgConversationsOptions) =>
      exitWith(() => runIgConversations(deps(ctx), options)),
    );
  ig.command("show")
    .description("Una conversación con lo que escribió la persona (dato personal)")
    .argument("<id>", "el id de la conversación (agentsales ig conversations)")
    .option("--json", "salida en JSON")
    .action((id: string, options: { json?: boolean }) =>
      exitWith(() => runIgShow(deps(ctx), id, options)),
    );
  ig.command("return")
    .description("Devuelve una conversación a las respuestas automáticas")
    .argument("<id>", "el id de la conversación")
    .action((id: string) => exitWith(() => runIgReturn(deps(ctx), id)));
  ig.command("simulate")
    .description(
      "Inventa un comentario o un mensaje y recorre el flujo completo en simulación (para probar y la demo)",
    )
    .argument("<tipo>", "comment o dm")
    .argument("<texto>", "lo que escribe la persona inventada")
    .option("--broker <slug>", "el corredor (si ves más de uno)")
    .option("--media <id>", "el post comentado (para una palabra de un solo post)")
    .option("--no-wait", "no espera al worker")
    .action(
      (kind: string, text: string, options: { broker?: string; media?: string; wait?: boolean }) =>
        exitWith(() =>
          runIgSimulate(deps(ctx), kind, text, {
            ...(options.broker === undefined ? {} : { broker: options.broker }),
            ...(options.media === undefined ? {} : { media: options.media }),
            noWait: options.wait === false,
          }),
        ),
    );
}
