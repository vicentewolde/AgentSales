import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type AppDeps, createApp, localAccess, mountApi, routePathOf } from "@agentsales/api";
import { testAuth, testDeps, testStorage, withAdminSession } from "@agentsales/api/testing";
import {
  ALL_SCOPE,
  type AppError,
  type BrokerData,
  type ContentRunReport,
  type ContentRunStage,
  type ImportReport,
  listingSubject,
  type MarketplaceStartOptions,
  type NewContent,
  type NewListing,
  type PublicationOperations,
  type PublishMode,
} from "@agentsales/core";
import type { InMemoryMediaStorage } from "@agentsales/core/testing";
import {
  createInMemoryBrokerRepository,
  createInMemoryContentRepositories,
  createInMemoryEditorialProfileRepository,
  createInMemoryImportRunRepository,
  createInMemoryJobQueue,
  createInMemoryLeadRepository,
  createInMemoryListingLock,
  createInMemoryListingPageRepository,
  createInMemoryListingRepository,
  createInMemoryMediaRepository,
  createInMemoryPlanRunRepository,
  createInMemoryPlatformAccountRepository,
  createInMemoryPostLock,
  createInMemoryPostRepository,
  createInMemoryPostUploadRepository,
  createInMemoryPublicationRepository,
  createPublicationScenario,
} from "@agentsales/core/testing";
import { type ApiClient, createApiClient } from "../src/api-client.js";
import { createColors } from "../src/colors.js";
import type { Io } from "../src/output.js";
import { localServerUrl } from "../src/server.js";
import type { PutFile } from "../src/upload.js";

export const PORT = 8787;

export type HarnessOptions = {
  deps?: Partial<AppDeps>;
  /** Se llama antes de cada petición: lanzar simula una falla de red. */
  beforeRequest?: (url: string, method: string) => void;
  /**
   * Se llama con la respuesta de la API: la API ya hizo el cambio (simula un corte después), o
   * simula un servidor de otra versión que cambia la respuesta (F9.5-T11, `rewriteJson`).
   */
  afterResponse?: (url: string, method: string, response: Response) => Response | Promise<Response>;
  /**
   * La versión de la CLI del cliente (F9.5-T11): con ella, compara la del servidor. Sin ella, no
   * compara (la API de prueba es `0.0.1`).
   */
  cliVersion?: string;
  /** Sin la sesión del administrador por defecto (F7-T06: probar `login` y lo que pasa sin sesión). */
  anonymous?: boolean;
};

/**
 * La API real en proceso (`createApp` con repositorios en memoria) detrás del cliente de la CLI,
 * sin red: `fetch` es `app.request` (spec F1-T12). Guarda lo que la CLI imprime.
 */
export function harness(options: HarnessOptions = {}) {
  const importRuns = createInMemoryImportRunRepository({ nextId: randomUUID });
  const listings = createInMemoryListingRepository({ nextId: randomUUID });
  // Ids uuid, como Postgres: las rutas `/brokers/:id` los exigen (F7-T16).
  const brokers = createInMemoryBrokerRepository([], { nextId: randomUUID });
  const media = createInMemoryMediaRepository();
  const queue = createInMemoryJobQueue();
  // Los posts de una marca (F9-T12): la CLI de `post` habla con sus rutas.
  const posts = createInMemoryPostRepository();
  // Los leads (F10): la CLI de `leads` habla con sus rutas.
  const leads = createInMemoryLeadRepository();
  // Los planes de ideas (F9-T21): sus ideas son posts; su gasto entra al tope de IA.
  const planRuns = createInMemoryPlanRunRepository({ posts });
  // El gasto de IA por corredor (F7-T12) cruza la corrida con su aviso o su post, como Postgres.
  const content = createInMemoryContentRepositories({
    nextId: randomUUID,
    brokerOfListing: async (id) => (await listings.get(id))?.brokerId ?? null,
    brokerOfPost: async (id) => (await posts.get(id))?.brokerId ?? null,
    planRuns: () => planRuns.all(),
  });
  // La API y el candado comparten repositorios: el candado se arma con los que quedan después de
  // los reemplazos de `options.deps`, salvo que el test traiga el suyo. Las publicaciones completas
  // (la app solo lee) son del arnés; un test que trae las suyas trae también su candado.
  if (options.deps?.publications !== undefined && options.deps.lock === undefined) {
    throw new Error("harness: con publications, pasa también lock (el que las cambia)");
  }
  const publications = createInMemoryPublicationRepository();
  const platformAccounts = createInMemoryPlatformAccountRepository({ nextId: randomUUID });
  // El perfil editorial de cada marca (F9-T09).
  const editorialProfiles = createInMemoryEditorialProfileRepository();
  // R2 en memoria (spec F8 §4.4): `import` sube con las URLs firmadas a este doble.
  const storage = testStorage();
  const repos = {
    storage,
    listings,
    brokers,
    media,
    contentRuns: content.contentRuns,
    contents: content.contents,
    platformAccounts,
    editorialProfiles,
    ...options.deps,
  };
  // La página pública de cada propiedad (F13), sobre los mismos avisos.
  const listingPages =
    options.deps?.listingPages ?? createInMemoryListingPageRepository({ listings: repos.listings });
  const lock =
    options.deps?.lock ??
    createInMemoryListingLock({
      brokers: repos.brokers,
      listings: repos.listings,
      media: repos.media,
      contentRuns: repos.contentRuns,
      contents: repos.contents,
      publications,
      platformAccounts: repos.platformAccounts,
    });
  // El candado del post (F9), con los mismos repositorios que la API y el candado del aviso.
  const postLock = createInMemoryPostLock({
    brokers: repos.brokers,
    posts,
    postUploads: createInMemoryPostUploadRepository(),
    media: repos.media,
    contentRuns: repos.contentRuns,
    contents: repos.contents,
    publications,
    platformAccounts: repos.platformAccounts,
  });
  // Con la sesión del administrador en cada pedido (F7-T06): los comandos de antes siguen igual.
  // Los usuarios y sesiones de la API, para sembrar el de un corredor (F7-T16).
  const auth = testAuth();
  // Montada bajo `/api`, como la sirve `server.ts` (spec F8 §4.3).
  const created = mountApi(
    createApp(
      testDeps({
        auth: { ...auth, brokers: repos.brokers },
        access: localAccess(PORT, 5173),
        importRuns,
        queue,
        publications,
        posts,
        leads,
        postLock,
        planRuns,
        ...repos,
        listingPages,
        lock,
      }),
    ),
  );
  // La sesión de la CLI: la bitácora registra `actor: cli` (F7-T10).
  const app = options.anonymous ? created : withAdminSession(created, { client: "cli" });
  const requests: string[] = [];
  const sent: { origin: string; path: string; token: string | null }[] = [];
  const fetchApp = async (input: string | URL | Request, init?: RequestInit) => {
    const original = new URL(input instanceof Request ? input.url : String(input));
    // A qué servidor iba y con qué token (F8-T08): uno remoto se atiende con la misma app local.
    const authorization = new Headers(init?.headers).get("authorization");
    sent.push({
      origin: original.origin,
      path: routePathOf(original.pathname),
      token: authorization?.replace(/^Bearer /, "") ?? null,
    });
    const url = `${localServerUrl(PORT)}${original.pathname}${original.search}`;
    const method = init?.method ?? "GET";
    // Sin el prefijo `/api`: los tests nombran las rutas como la tabla de permisos.
    requests.push(`${method} ${routePathOf(new URL(url).pathname)}`);
    options.beforeRequest?.(url, method);
    const response = await app.request(url, init);
    return (await options.afterResponse?.(url, method, response)) ?? response;
  };
  // Con su tipo por nombre (`ApiClient`): el inferido de `hc<AppType>` es más largo de lo que el
  // compilador sabe escribir en las declaraciones del arnés (TS7056).
  const client: ApiClient = createApiClient(localServerUrl(PORT), {
    fetch: fetchApp,
    version: options.cliVersion,
  });
  const own = <T>(name: keyof AppDeps, repository: T): T => {
    if (options.deps?.[name] !== undefined) {
      throw new Error(`harness: ${name} vino en options.deps; usa el del test`);
    }
    return repository;
  };
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    print: (text) => out.push(text),
    printError: (text) => err.push(text),
    colors: createColors(false),
  };
  return {
    client,
    /** El `PUT` de la CLI a R2, contra el doble de la API (lee el archivo y lo "sube"). */
    putFile: memoryPutFile(storage),
    /** Un cliente con el token de una sesión (el de `agentsales login`). */
    clientWith: (token: string): ApiClient =>
      createApiClient(localServerUrl(PORT), { fetch: fetchApp, token }),
    /** Un cliente para otro servidor (F8-T08): la misma API en proceso; `sent` dice a cuál iba. */
    clientAt: (server: string, token?: string): ApiClient =>
      createApiClient(
        server,
        token === undefined ? { fetch: fetchApp } : { fetch: fetchApp, token },
      ),
    /** Cada pedido: el servidor al que iba, la ruta y el token que llevaba. */
    sent,
    io,
    out,
    err,
    text: () => out.join("\n"),
    errors: () => err.join("\n"),
    requests,
    importRuns,
    /** La página pública de cada propiedad (F13). */
    listingPages,
    queue,
    /** Usuarios y sesiones de la API (`seed.user`, `seed.session`, `tokens`). */
    auth,
    // Los repositorios en memoria del arnés, para armar casos. Si el test reemplazó uno con
    // `options.deps` (`publicationHarness`), ese no es el de la API: leerlo aquí falla, y el test
    // usa el suyo.
    get listings() {
      return own("listings", listings);
    },
    get brokers() {
      return own("brokers", brokers);
    },
    get media() {
      return own("media", media);
    },
    get contentRuns() {
      return own("contentRuns", content.contentRuns);
    },
    get contents() {
      return own("contents", content.contents);
    },
    get publications() {
      return own("publications", publications);
    },
    get platformAccounts() {
      return own("platformAccounts", platformAccounts);
    },
    get storage() {
      return own("storage", storage);
    },
    get editorialProfiles() {
      return own("editorialProfiles", editorialProfiles);
    },
    /** Los posts de la API (F9-T12) y su candado (para mover publicaciones como el worker). */
    posts,
    /** Los leads de la API (F10): el test los siembra como lo haría el webhook. */
    leads,
    postLock,
    /** Los planes de ideas de la API (F9-T21): el test los corre como el worker (`runPlan`). */
    planRuns,
  };
}

/**
 * Un servidor de otra versión (F9.5-T11): la misma respuesta (estado y cabeceras) con su JSON
 * cambiado por `change`, por ejemplo con un valor de enum que esta CLI no conoce.
 */
export async function rewriteJson(
  response: Response,
  change: (body: Record<string, unknown>) => void,
): Promise<Response> {
  const body = (await response.json()) as Record<string, unknown>;
  change(body);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

/**
 * Un `PutFile` que hace de R2 con el doble en memoria: lee el archivo del disco y lo entrega a
 * `receiveUpload`, que exige las cabeceras firmadas, el largo y el sha256. `fail` simula fallos.
 */
export function memoryPutFile(
  storage: InMemoryMediaStorage,
  fail?: (name: string, attempt: number) => Error | undefined,
): PutFile & { attempts: Map<string, number> } {
  const attempts = new Map<string, number>();
  const put: PutFile = async ({ url, headers, file, onProgress }) => {
    const attempt = (attempts.get(file.path) ?? 0) + 1;
    attempts.set(file.path, attempt);
    const bytes = new Uint8Array(await readFile(file.path));
    onProgress(Math.floor(bytes.byteLength / 2));
    const failure = fail?.(file.path, attempt);
    if (failure !== undefined) throw failure;
    onProgress(bytes.byteLength - Math.floor(bytes.byteLength / 2));
    await storage.receiveUpload(url, headers, bytes);
  };
  return Object.assign(put, { attempts });
}

/**
 * Un aviso preparado con la cuenta conectada (el escenario de publicación de core, con ids uuid; de
 * Instagram, o de Portal o Marketplace con `platform`) y la CLI sobre la API real en proceso. `h.*` son los
 * repositorios del arnés; los del escenario están en `t`. `operations` son las de Portal que usa la
 * API (dobles: nunca Mercado Libre).
 */
export async function publicationHarness(
  options: {
    approve?: boolean;
    account?: boolean;
    publishMode?: PublishMode;
    queueFails?: () => AppError | undefined;
    platform?: "instagram" | "portal_inmobiliario" | "fb_marketplace";
    operations?: PublicationOperations;
    /** Marketplace: el límite y si hay token de la UF (por defecto, 3 y con token). */
    marketplace?: MarketplaceStartOptions;
    beforeRequest?: HarnessOptions["beforeRequest"];
    afterResponse?: HarnessOptions["afterResponse"];
  } = {},
) {
  const t = await createPublicationScenario({
    nextId: randomUUID,
    approve: options.approve ?? true,
    account: options.account ?? true,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.queueFails === undefined ? {} : { queueFails: options.queueFails }),
  });
  const operations = options.operations;
  const h = harness({
    ...(options.beforeRequest === undefined ? {} : { beforeRequest: options.beforeRequest }),
    ...(options.afterResponse === undefined ? {} : { afterResponse: options.afterResponse }),
    deps: {
      listings: t.listings,
      brokers: t.brokers,
      media: t.media,
      fieldDefinitions: t.fieldDefinitions,
      storage: t.storage,
      contents: t.contents,
      contentRuns: t.contentRuns,
      platformAccounts: t.platformAccounts,
      publications: t.publications,
      lock: t.deps.lock,
      queue: t.deps.queue,
      publishMode: options.publishMode ?? "dry-run",
      operationsFor: (platform) => (platform === "portal_inmobiliario" ? operations : undefined),
      marketplace: options.marketplace ?? { dailyLimit: 3, ufConfigured: true },
    },
  });
  return { h, t };
}

/** Reloj falso: `sleep` avanza el tiempo y avisa a `onTick` (que hace de worker). */
export function fakeClock(onTick: (elapsedMs: number) => Promise<void> | void = () => {}) {
  let now = 0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
      await onTick(now);
    },
  };
}

/** Corredor sintético (datos inventados). */
export const brokerData = (slug: string): BrokerData => ({
  slug,
  name: "Persona Inventada",
  brandName: `Marca ${slug}`,
  primaryColor: "#112233",
  secondaryColor: "#112233",
  whatsapp: null,
  email: null,
  instagramHandle: null,
  website: null,
  tone: null,
  fixedHashtags: [],
});

/** Aviso sintético (datos inventados). */
export const newListing = (
  brokerId: string,
  externalRef: string,
  extra: Partial<NewListing> = {},
): NewListing => ({
  brokerId,
  externalRef,
  category: "real_estate",
  source: "xlsx",
  operation: "sale",
  propertyType: "Departamento",
  region: "Metropolitana",
  comuna: "Ñuñoa",
  address: "Calle Inventada 123",
  unitNumber: null,
  showExactAddress: false,
  priceAmount: 5800,
  priceCurrency: "UF",
  highlights: null,
  internalNotes: null,
  attributes: { dormitorios: 3 },
  sourceHash: "hash",
  ...extra,
});

/** Reporte de una carga con dos avisos creados y uno con errores (datos inventados). */
export const sampleReport = (): ImportReport => ({
  headers: { unknown: ["vista_al_mar"], missing: [], duplicated: [] },
  broker: { slug: "marca", outcome: "created", issues: [], warnings: [] },
  rows: [
    {
      rowNumber: 3,
      externalRef: "P-001",
      outcome: "created",
      listingId: randomUUID(),
      errors: [],
      warnings: [],
    },
    {
      rowNumber: 4,
      externalRef: "P-002",
      outcome: "created",
      listingId: randomUUID(),
      errors: [],
      warnings: ["Sin fotos: queda en borrador"],
    },
    {
      rowNumber: 5,
      externalRef: "P-003",
      outcome: "failed",
      listingId: null,
      errors: [
        {
          column: "precio",
          key: "precio",
          code: "FIELD_REQUIRED",
          message: "Falta el precio",
        },
      ],
      warnings: [],
    },
  ],
  media: { filesUploaded: 3, filesExisting: 0, filesSkipped: 1, filesFailed: 0 },
});

/** Hace de worker: lleva la carga a `running` y después la termina con `report`. */
export function simulateWorker(
  h: ReturnType<typeof harness>,
  report: ImportReport = sampleReport(),
) {
  const runId = async () => {
    const [run] = await h.importRuns.list(1, ALL_SCOPE);
    if (run === undefined) throw new Error("no hay cargas");
    return run.id;
  };
  return {
    start: async () => {
      await h.importRuns.markRunning(await runId());
    },
    finish: async () => {
      const id = await runId();
      const created = report.rows.filter((row) => row.outcome === "created").length;
      const failed = report.rows.filter((row) => row.outcome === "failed").length;
      await h.importRuns.recordListingsResult(id, {
        brokerId: null,
        counts: {
          rowsTotal: report.rows.length,
          rowsCreated: created,
          rowsUpdated: 0,
          rowsSkipped: 0,
          rowsFailed: failed,
        },
        report,
      });
      await h.importRuns.markSucceeded(id);
    },
    fail: async (code: string, message: string) => {
      await h.importRuns.markFailed(await runId(), { code, message });
    },
  };
}

/** Una propiedad lista (con una foto) del corredor `marca`, para preparar su contenido. */
export async function readyListing(h: ReturnType<typeof harness>, externalRef = "P-001") {
  const broker =
    (await h.brokers.findBySlug("marca")) ?? (await h.brokers.create(brokerData("marca")));
  const listing = await h.listings.create(newListing(broker.id, externalRef));
  await h.listings.promoteToReady(listing.id);
  await h.media.create({
    listingId: listing.id,
    brokerId: broker.id,
    kind: "image",
    storagePath: `brokers/${broker.id}/listings/${listing.id}/original/foto.jpg`,
    mime: "image/jpeg",
    bytes: 1000,
    checksum: `sha-${externalRef}`,
    sortOrder: 0,
    isCover: true,
  });
  return listing;
}

/** Textos sintéticos de los tres canales (datos inventados). */
export const sampleContents = (instagramBody = "Departamento luminoso en Ñuñoa."): NewContent[] =>
  (["instagram", "portal_inmobiliario", "fb_marketplace"] as const).map((platform) => ({
    platform,
    title: platform === "instagram" ? null : "Departamento en venta en Ñuñoa",
    body: platform === "instagram" ? instagramBody : "Departamento en venta en Ñuñoa.",
    hashtags:
      platform === "instagram"
        ? ["#nunoa", "#departamento", "#venta", "#santiago", "#propiedades"]
        : [],
    llmProvider: "fake",
    llmModel: "modelo-falso",
    promptVersion: "listing-content-v1",
    rawOutput: {},
  }));

/** Reporte sintético de una corrida completa. */
export const sampleContentReport = (): ContentRunReport => ({
  media: { processed: 1, existing: 0, failed: 0 },
  renders: { rendered: 2, existing: 0 },
  reel: "none",
  llm: {
    provider: "fake",
    model: "modelo-falso",
    promptVersion: "listing-content-v1",
    attempts: 1,
    durationMs: 12_000,
  },
  warnings: ["Foto 1: es angosta para Portal Inmobiliario (menos de 1200 px)"],
});

/** Hace de worker para la corrida de contenido más reciente de un aviso. */
export function simulateContentWorker(h: ReturnType<typeof harness>, listingId: string) {
  const runId = async () => {
    const run = await h.contentRuns.latest(listingSubject(listingId));
    if (run === null) throw new Error("no hay corridas");
    return run;
  };
  return {
    stage: async (stage: ContentRunStage) => {
      const run = await runId();
      await h.contentRuns.markRunning(run.id);
      await h.contentRuns.setStage(run.id, stage);
    },
    finish: async (contents = sampleContents()) => {
      const run = await runId();
      await h.contentRuns.markRunning(run.id);
      await h.contentRuns.markSucceeded(run.id, {
        report: sampleContentReport(),
        contents: run.texts ? contents : [],
      });
    },
    fail: async (code: string, message: string) => {
      const run = await runId();
      await h.contentRuns.markRunning(run.id);
      await h.contentRuns.markFailed(run.id, { code, message }, { warnings: [] });
    },
  };
}
