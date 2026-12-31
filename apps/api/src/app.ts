import {
  AppError,
  type BrandKnowledgeRepository,
  type Broker,
  type BrokerPurgeRepository,
  type BrokerRepository,
  type CardStylePreviewer,
  type CardStyleRepository,
  type ContentRepository,
  type ContentRunRepository,
  type EditorialProfileRepository,
  type FieldDefinitionRepository,
  type HealthCheckName,
  type HealthReport,
  type ImageAiPricing,
  type ImportRunRepository,
  type JobQueue,
  type KnowledgeProposalRepository,
  type LeadRepository,
  type LeadWebhookKeyRepository,
  type LeadWebhookSecretDeps,
  type ListingLock,
  type ListingPageRepository,
  type ListingRepository,
  type LogoNormalizer,
  type MarketplaceStartOptions,
  type MediaRepository,
  type MediaStorage,
  type MercadoLibreAuth,
  type MetaDeletionRepository,
  type OAuthStateRepository,
  type PlanRunRepository,
  type Platform,
  type PlatformAccountRepository,
  type PostCardTextRepository,
  type PostImageRunRepository,
  type PostImageSourcesConfig,
  type PostLock,
  type PostRepository,
  type PostUploadRepository,
  type PublicationOperations,
  type PublicationRepository,
  type PublishMode,
  type RawBrokerSheet,
  type Subject,
  type TourSceneHeadReader,
  type TourSceneRepository,
  type XAuth,
} from "@agentsales/core";
import { Hono, type MiddlewareHandler } from "hono";
import { API_PREFIX } from "./access.js";
import { type AppEnv, type AuthDeps, authenticate, sessionCookieName } from "./auth.js";
import { createErrorHandler, notFoundHandler } from "./errors.js";
import { type HealthCheck, type HealthDetails, runHealth } from "./health.js";
import type { AppLogger } from "./logger.js";
import { type RateLimitDeps, rateLimitByIp, rateLimitByUser } from "./rate-limit.js";
import { type RequestContext, withEventUser, withPostEventUser } from "./request-context.js";
import { requestLogger } from "./request-logger.js";
import { type AccountRoutesDeps, accountRoutes } from "./routes/accounts.js";
import { authRoutes } from "./routes/auth.js";
import { brandKnowledgeRoutes } from "./routes/brand-knowledge.js";
import { brandWeekRoutes } from "./routes/brand-week.js";
import { brokerRoutes } from "./routes/brokers.js";
import { cardStyleRoutes } from "./routes/card-style.js";
import { contentRoutes, contentRunRoutes, listingContentRoutes } from "./routes/content.js";
import { editorialProfileRoutes } from "./routes/editorial-profile.js";
import { importRoutes } from "./routes/imports.js";
import {
  accountRepliesRoutes,
  brokerInstagramRoutes,
  type InstagramRoutesDeps,
  instagramConversationRoutes,
  instagramWebhookRoutes,
  listingInstagramRoutes,
} from "./routes/instagram.js";
import { brokerLeadRoutes, leadRoutes, leadWebhookRoutes } from "./routes/leads.js";
import { listingTourRoutes } from "./routes/listing-tour.js";
import { listingRoutes } from "./routes/listings.js";
import { type MetaSignatureVerifier, metaRoutes } from "./routes/meta.js";
import { musicRoutes } from "./routes/music.js";
import { type OAuthDeps, oauthRoutes } from "./routes/oauth.js";
import { type LinkedInOAuthDeps, linkedinOAuthRoutes } from "./routes/oauth-linkedin.js";
import { planRoutes } from "./routes/plans.js";
import { postCardTextRoutes } from "./routes/post-card-texts.js";
import { postRoutes } from "./routes/posts.js";
import { publicListingRoutes } from "./routes/public-listings.js";
import {
  listingPublicationRoutes,
  operationDeps,
  publicationRoutes,
} from "./routes/publications.js";
import { scheduleRoutes } from "./routes/schedule.js";
import { trackingRoutes } from "./routes/tracking.js";
import { usageRoutes } from "./routes/usage.js";
import { userRoutes } from "./routes/users.js";
import { ownedBy } from "./scope.js";
import { type ApiAccess, csrfGuard, hostGuard, jsonBodyLimit, originGuard } from "./security.js";

export type AppDeps = {
  /** Usuarios y sesiones (F7, ADR-0021): sin sesión, solo las rutas públicas (`access.ts`). */
  auth: AuthDeps;
  /**
   * El usuario del pedido, para la bitácora (spec F7 §4.3): `server.ts` lo compone con
   * `AsyncLocalStorage` (`request-context-node.ts`), que no puede llegar a `AppType`.
   */
  requestContext: RequestContext;
  /** Los `state` del OAuth ya usados: el de Mercado Libre sirve una vez (spec F7 §4.12). */
  oauthStates: OAuthStateRepository;
  checks: Record<HealthCheckName, HealthCheck>;
  publishMode: PublishMode;
  /** El ambiente que informa `/health` (spec F8 §4.2); sin él, no se informa. */
  environment?: "development" | "production";
  version: string;
  logger: AppLogger;
  /** Hosts y orígenes permitidos: `localAccess(API_PORT, WEB_PORT)` o `internetAccess(PUBLIC_URL)`. */
  access: ApiAccess;
  /** Solo para tests; por defecto `DEFAULT_CHECK_TIMEOUT_MS`. */
  checkTimeoutMs?: number;
  /** La versión de la base y el estado del respaldo en `/health` (F6-T14). */
  healthDetails?: HealthDetails;
  // Puertos de core (no los adaptadores): así `AppType` no arrastra drizzle ni el SDK de S3.
  listings: ListingRepository;
  /** La página pública de cada propiedad (F13, ADR-0047). */
  listingPages: ListingPageRepository;
  /** El recorrido 3D propio de cada propiedad: sus vistas SPZ (spec F13 §4.5, ADR-0050). */
  tourScenes: TourSceneRepository;
  /**
   * Lee el comienzo de un escaneo en R2 y lo descomprime en parte, para validar su cabecera
   * (`readTourSceneHead` con `node:zlib`, lo compone `server.ts`).
   */
  readTourSceneHead: TourSceneHeadReader;
  brokers: BrokerRepository;
  media: MediaRepository;
  fieldDefinitions: FieldDefinitionRepository;
  /**
   * Las URLs de lectura temporales de los medios (fotos, renders y reel); desde F7-T14, subir el
   * logo de un corredor, y desde F8 (spec §4.4, ADR-0025) firmar las subidas directas de una carga,
   * revisar que llegaron y borrarlas; desde F9.5-T19, ver si una pista de música está en R2;
   * desde F9.7 (B7), leer las láminas de un carrusel para su PDF de LinkedIn.
   */
  storage: Pick<
    MediaStorage,
    "signedReadUrl" | "put" | "signedUploadUrl" | "list" | "delete" | "head" | "get"
  >;
  /** El logo de un corredor con sharp (`@agentsales/media/logo`; F7-T14). */
  logos: LogoNormalizer;
  /** sha256 hexadecimal de unos bytes (`node:crypto`, lo compone `server.ts`). */
  sha256Bytes: (bytes: Uint8Array) => string;
  /** La planilla de un corredor (`writeBrokerTemplate` con la plantilla oficial; F7-T14). */
  brokerTemplate: (broker: Broker) => Promise<Uint8Array>;
  /** La hoja Corredor de una planilla (`readBrokerWorkbook` de importers; F9.5-T16). */
  readBrokerTemplate: (bytes: Uint8Array) => Promise<RawBrokerSheet>;
  // Importación (F1-T11): la API solo crea el run y encola (ADR-0005).
  importRuns: ImportRunRepository;
  queue: JobQueue;
  /** uuid de una carga nueva: se necesita antes de crearla, para sus claves de R2 (spec F8 §4.4). */
  newId: () => string;
  /** `MAX_IMPORT_UPLOAD_MB` en bytes: el tope de cada archivo de una carga (y de un post). */
  maxUploadBytes: number;
  /** `MAX_VIDEO_MB` en bytes: el tope de un video de un post (el de la carga, F9-T10). */
  maxVideoBytes: number;
  // Contenido (F2-T12): la API pide corridas y edita textos; las corre el worker (ADR-0012).
  contentRuns: ContentRunRepository;
  contents: ContentRepository;
  /**
   * Candado por aviso (ADR-0014, spec F3 §4.2): pedir una corrida y editar corren dentro de él (y,
   * desde T15, aprobar y publicar). `server.ts` compone `createListingLock` sobre la misma base.
   */
  lock: ListingLock;
  /**
   * Posts de marca (F9, ADR-0029): el dueño de un recurso de un post (el corredor del post) y sus
   * rutas (`/posts`, F9-T10).
   */
  posts: PostRepository;
  // Leads (F10, ADR-0033): los guarda la API (el webhook de ManyChat y el panel) y los lee la CLI.
  leads: LeadRepository;
  /** El hash del secreto del webhook de cada corredor. */
  leadWebhookKeys: LeadWebhookKeyRepository;
  /**
   * F13 etapa 2 (ADR-0049): las respuestas en Instagram (palabras, ajustes, conversaciones y
   * registro) y lo del webhook de Meta (la firma, el «Verify Token» y el HMAC del IGSID).
   */
  igReplies: InstagramRoutesDeps["igReplies"];
  igWebhook: InstagramRoutesDeps["igWebhook"];
  igMessaging: InstagramRoutesDeps["igMessaging"];
  /** El azar, el hash y la comparación del secreto (`node:crypto`, lo compone `server.ts`). */
  leadSecrets: Pick<LeadWebhookSecretDeps, "randomSecret" | "hash" | "safeEqual">;
  /**
   * Candado por post (ADR-0029, punto 3): las rutas de posts escriben dentro de él, con los eventos
   * firmados por el usuario del pedido. `server.ts` compone `createPostLock` sobre la misma base.
   */
  postLock: PostLock;
  /**
   * Las subidas de medios de los posts, solo para leer (F9-T17): `GET /posts/:id` cuenta las
   * `uploaded` que el worker todavía revisa. Los cambios van en el candado del post.
   */
  postUploads: Pick<PostUploadRepository, "listByPost">;
  /**
   * Conseguir imágenes para un post (F9.5-T25, ADR-0038): los pedidos (el worker los atiende con
   * `post.image`), la biblioteca de Pixabay (sin `PIXABAY_API_KEY`, `null`) y el precio y el tope de
   * la IA (sin `GEMINI_API_KEY`, `null`). También el gasto de imágenes de `GET /usage`.
   */
  postImageRuns: PostImageRunRepository;
  imageSources: PostImageSourcesConfig;
  /** El precio y el tope de la IA de imágenes (para `GET /usage`, aunque falte la clave). */
  imageAiPricing: ImageAiPricing;
  /**
   * El perfil editorial de cada corredor o marca (F9-T09): lo lee la IA de los posts. Desde F9.7
   * (ADR-0043), envuelto con `editorialProfilesWithKnowledge`: al leerlo trae el conocimiento.
   */
  editorialProfiles: EditorialProfileRepository;
  /** F9.7 (ADR-0043): el conocimiento de la marca y las lecturas de «Actualizar desde un texto». */
  brandKnowledge: BrandKnowledgeRepository;
  knowledgeProposals: KnowledgeProposalRepository;
  /** F9.7 B4: el estilo de las imágenes de la marca, el tema de cada post y su lámina de muestra. */
  cardStyles: CardStyleRepository;
  cardStylePreview: CardStylePreviewer;
  /** F9.7 B5: los textos de las láminas de cada post. */
  cardTexts: PostCardTextRepository;
  /**
   * Los planes de ideas (F9-T21, ADR-0030): pedirlos (`content.plan` los corre en el worker), listar
   * los de una marca y ver uno con sus ideas.
   */
  planRuns: PlanRunRepository;
  /**
   * Publicaciones (F3-T15): leer las de un aviso y su bitácora, y saber de qué aviso es una antes
   * del candado. Los cambios de estado van dentro del candado, con sus repositorios. El gasto de X
   * del mes de una cuenta, para la lista para publicar a diario (F9.5-T27).
   */
  publications: Pick<
    PublicationRepository,
    "get" | "listBySubject" | "listEvents" | "listByStatus" | "listForTracking" | "sumCostUsdSince"
  >;
  // Cuentas (F3-T13): conectar con el token del panel de Meta o por OAuth, y desconectar.
  platformAccounts: PlatformAccountRepository;
  /** Instagram Login, si el OAuth tiene su par de la app, y si la cookie va `Secure`. */
  instagram: OAuthDeps["instagram"];
  /** Discord (F9-T14): leer el webhook al conectarlo (`createDiscordWebhooks`), sin publicar. */
  discord: AccountRoutesDeps["discord"];
  /**
   * X (F9-T16, spec F9 §4.7): el OAuth con PKCE (`createXAuth`, que también renueva el token en el
   * refresco a pedido), si está el par de la app, si la cookie va `Secure` (`X_REDIRECT_URI`
   * `https://`), el verificador de PKCE (`createPkcePair`) y el inicio del OAuth en el host de
   * `X_REDIRECT_URI` (como `instagramStartUrl`).
   */
  x: Omit<OAuthDeps["x"], "auth"> & { auth: XAuth; startUrl: string };
  /**
   * LinkedIn (F9-T15): el OAuth del perfil personal (`createLinkedInAuth`), si está el par de la app,
   * si la cookie del `state` va `Secure` (dirección de retorno `https://`) y dónde empieza el OAuth
   * (`/api/oauth/linkedin/start` en el host de `LINKEDIN_REDIRECT_URI`).
   */
  linkedin: LinkedInOAuthDeps["linkedin"] & { startUrl: string };
  /**
   * TikTok (F9-T26): Login Kit (`createTikTokAuth`), si tiene el par de la app, la cookie `Secure`
   * y el inicio del OAuth. Sin el par (`configured: false`), conectar TikTok vuelve al panel con
   * `TIKTOK_NOT_CONFIGURED`.
   */
  tiktok: OAuthDeps["tiktok"];
  /**
   * YouTube (F9.8): el OAuth de Google (`createYouTubeAuth`), si tiene el par de la app, la cookie
   * `Secure` y el inicio del OAuth. Sin el par, conectar vuelve al panel con
   * `YOUTUBE_NOT_CONFIGURED`; desconectar revoca igual (revocar no lo necesita).
   */
  youtube: OAuthDeps["youtube"];
  /**
   * Mercado Libre (spec F4 §4.2): el OAuth con la dirección pegada, `configured` si está el par de
   * la app (sin él, conectar no llama) y la dirección de retorno que se muestra (`ML_REDIRECT_URI`).
   */
  mercadoLibre: {
    auth: MercadoLibreAuth;
    configured: boolean;
    redirectUri: string;
    /**
     * Con HTTPS (internet), la cookie `__Host-` del `state` y la vuelta automática (spec F8 §4.3,
     * T19); sin él (el Mac), la dirección se sigue pegando.
     */
    secureCookie: boolean;
  };
  /**
   * Pausar, reactivar, cerrar y el sync de Portal (spec F4 §4.9, F4-T19): las operaciones de cada
   * plataforma, **sin envolver** (el modo lo decide la publicación). `server.ts` compone las de
   * Portal con un cliente de ítems de 10 s por llamada (`MERCADOLIBRE_API_TIMEOUT_MS`).
   */
  operationsFor(platform: Platform): PublicationOperations | undefined;
  /** Solo para tests; por defecto `OPERATION_TIMEOUT_MS` (15 s). */
  operationTimeoutMs?: number;
  /**
   * Marketplace (spec F5 §4.6 y §4.7): el límite diario (`MARKETPLACE_DAILY_LIMIT`) y si hay token
   * para convertir la UF (`BCCH_API_TOKEN`). Sin esto, el límite es 3 y la UF no se convierte.
   */
  marketplace?: MarketplaceStartOptions;
  /**
   * Si el ambiente permite el formulario automático de Marketplace (`marketplaceAutomationEnabled`
   * de config: todo menos producción, spec F8 §4.10, D4). En producción, conectar un perfil, pedir
   * su inicio de sesión y publicar con una cuenta de perfil dan `MARKETPLACE_AUTOMATION_NOT_ALLOWED`,
   * y pasar un perfil a mano o desconectarlo no toca el disco.
   */
  marketplaceAutomation: boolean;
  /**
   * Las vueltas de Meta (spec F8 §4.11, D18): la firma del `signed_request` (con `node:crypto`, la
   * compone `server.ts`) y los pedidos de borrado.
   */
  verifyMetaSignature: MetaSignatureVerifier;
  /** El hash con clave del `user_id` de un pedido de borrado (`createMetaUserIdHasher`). */
  hashMetaUserId: (userId: string) => string;
  metaDeletion: MetaDeletionRepository;
  /** Borrar un corredor y todo lo suyo (F9.5-T14, ADR-0035): solo el administrador. */
  brokerPurge: BrokerPurgeRepository;
  /** Firma del `state` del OAuth (`createStateSigner`, que compone `server.ts`). */
  oauthState: OAuthDeps["oauthState"];
  /** La URL absoluta del panel, adonde vuelve el OAuth. */
  panelUrl: string;
  /**
   * El inicio del OAuth (`/api/oauth/instagram/start`) en el host y la ruta de
   * `INSTAGRAM_REDIRECT_URI`: la cookie del `state` distingue `localhost` de `127.0.0.1`, así que el
   * enlace del panel y la CLI usa ese host (F3-T17); en internet es el mismo del panel (F8).
   */
  instagramStartUrl: string;
  /**
   * El reloj de conectar y refrescar (la ventana de 24 h y 30 días, F3-T14); por defecto la hora
   * actual. Lo fijan los tests.
   */
  now?: () => Date;
  /**
   * Los límites por IP y por usuario (spec F8 §4.8, ADR-0026), con la IP de `CLIENT_IP_HEADER` o
   * del socket. Obligatorio, para no olvidarlo: `null` solo en los tests que no los prueban.
   */
  rateLimit: RateLimitDeps | null;
};

/** Un middleware que no hace nada (un límite que no se configuró). */
const passThrough: MiddlewareHandler<AppEnv> = (_c, next) => next();

/**
 * La versión de AgentSales en cada respuesta de la API (spec F9.5 §4.2, ADR-0011): la CLI la
 * compara con la suya y avisa si difieren. La CLI tiene su copia del nombre (`api-client.ts`), para
 * no cargar la API; sus pruebas contra la API en proceso confirman que calzan.
 */
export const VERSION_HEADER = "X-AgentSales-Version";

/**
 * Pone la cabecera después de responder, así también la llevan los errores (`onError`), los 404 y
 * los rechazos de los guardias. `version` se leyó una vez al arrancar (`readApiVersion`).
 */
const versionHeader =
  (version: string): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    await next();
    c.header(VERSION_HEADER, version);
  };

/** Arma la API con sus dependencias inyectadas. Las rutas van encadenadas para el cliente `hc`. */
/** Cuánto se reutiliza el informe de `/health` para quien no es administrador. */
const PUBLIC_HEALTH_TTL_MS = 5_000;

export function createApp(input: AppDeps) {
  let publicHealth:
    | {
        at: number;
        body: {
          status: HealthReport["status"];
          publishMode: PublishMode;
          environment?: "development" | "production";
        };
      }
    | undefined;
  // Los eventos de la bitácora escritos por la API llevan el usuario del pedido (spec F7 §4.3).
  const deps: AppDeps = {
    ...input,
    lock: withEventUser(input.lock, input.requestContext),
    postLock: withPostEventUser(input.postLock, input.requestContext),
    // Lo que publicar necesita saber de Marketplace: la configuración y lo que permite el ambiente.
    marketplace: { ...input.marketplace, automation: input.marketplaceAutomation },
  };
  // La renovación de los tokens que rotan (X, F9-T16; TikTok, F9-T26; ADR-0029 punto 11), en un
  // solo lugar de la API: la usan el refresco a pedido de Cuentas y retirar borrando en X
  // (F9.5-T09), con la misma función del worker (`ensureRotatingAccessToken`, siempre bajo el
  // candado de credenciales de la base, que comparten la API y el worker: renovar el mismo token
  // en dos lugares a la vez lo invalida, S4). Sin el par de la app de una red, una cuenta suya por
  // renovar es TOKEN_REFRESH_NOT_CONFIGURED sin llamar ni cambiarla.
  const tokenRefreshers = {
    ...(deps.x.configured ? { x: deps.x.auth } : {}),
    ...(deps.tiktok.configured ? { tiktok: deps.tiktok.auth } : {}),
    ...(deps.youtube.configured ? { youtube: deps.youtube.auth } : {}),
  };
  // El refresco del token de Portal, solo con el par de la app (sin él, uno por vencer es
  // `MERCADOLIBRE_NOT_CONFIGURED` sin llamar).
  const publicationDeps = {
    ...deps,
    mercadoLibreRefresh: deps.mercadoLibre.configured ? deps.mercadoLibre.auth : null,
    tokenRefreshers,
  };
  // Lo que le falta al aviso para Marketplace depende de si se puede convertir la UF (spec F5 §4.6).
  const contentDeps = { ...deps, ufConfigured: deps.marketplace?.ufConfigured ?? false };
  // El corredor dueño de cada recurso por id (spec F7 §4.4): un corredor solo llega a lo suyo.
  const listingOwner = async (id: string) => (await deps.listings.get(id))?.brokerId ?? null;
  // Un post es de su corredor o marca (ADR-0029, punto 12), como un aviso.
  const postOwner = async (id: string) => (await deps.posts.get(id))?.brokerId ?? null;
  const viaSubject = async (subject: Subject | undefined) =>
    subject === undefined
      ? null
      : subject.kind === "listing"
        ? listingOwner(subject.id)
        : postOwner(subject.id);
  const notFound = (code: string, message: string) => (id: string) =>
    new AppError(code, `${message} ${id}`);
  const ownership = {
    listing: ownedBy(listingOwner, notFound("LISTING_NOT_FOUND", "No existe el aviso")),
    post: ownedBy(postOwner, notFound("POST_NOT_FOUND", "No existe el post")),
    contentRun: ownedBy(
      async (id) => viaSubject((await deps.contentRuns.get(id))?.subject),
      notFound("CONTENT_RUN_NOT_FOUND", "No existe la corrida"),
    ),
    content: ownedBy(
      async (id) => viaSubject((await deps.contents.get(id))?.subject),
      notFound("CONTENT_NOT_FOUND", "No existe el texto"),
    ),
    publication: ownedBy(
      async (id) => viaSubject((await deps.publications.get(id))?.subject),
      notFound("PUBLICATION_NOT_FOUND", "No existe la publicación"),
    ),
    importRun: ownedBy(
      async (id) => (await deps.importRuns.get(id))?.brokerId ?? null,
      notFound("IMPORT_RUN_NOT_FOUND", "No existe la carga"),
    ),
    lead: ownedBy(
      async (id) => (await deps.leads.get(id))?.brokerId ?? null,
      notFound("LEAD_NOT_FOUND", "No existe el lead"),
    ),
    account: ownedBy(
      async (id) => (await deps.platformAccounts.get(id))?.brokerId ?? null,
      notFound("ACCOUNT_NOT_FOUND", "No existe la cuenta"),
    ),
    // F13 etapa 2: una conversación de Instagram es del corredor de su cuenta.
    igConversation: ownedBy(
      async (id) => (await deps.igReplies.getConversation(id))?.brokerId ?? null,
      notFound("IG_CONVERSATION_NOT_FOUND", "No existe la conversación"),
    ),
    // Un plan de ideas es de su marca (F9-T21).
    plan: ownedBy(
      async (id) => (await deps.planRuns.get(id))?.brokerId ?? null,
      notFound("PLAN_RUN_NOT_FOUND", "No existe el plan"),
    ),
    // El corredor es su propio dueño: un corredor solo llega al suyo (F7-T13).
    broker: ownedBy(async (id) => id, notFound("BROKER_NOT_FOUND", "No existe el corredor")),
  };
  // Lo del worker (ADR-0037) para la agenda y la lista para publicar a diario (F9.5-T27): si se
  // apaga solo (sin el dato, no) y sus latidos. Solo lo ve el administrador.
  const workerDetails = {
    workerScheduled: deps.healthDetails?.workerIdleExit ?? false,
    ...(deps.healthDetails?.workerHeartbeats === undefined
      ? {}
      : { workerHeartbeats: deps.healthDetails.workerHeartbeats }),
  };
  const app = new Hono<AppEnv>()
    .use(versionHeader(deps.version))
    .use(requestLogger(deps.logger))
    .use(hostGuard(deps.access.allowedHosts))
    .use(jsonBodyLimit())
    .use(deps.rateLimit === null ? passThrough : rateLimitByIp(deps.rateLimit))
    .use(originGuard(deps.access.allowedOrigins, sessionCookieName(deps.auth.secureCookie)))
    .use(csrfGuard(deps.access.allowedOrigins))
    .use(authenticate(deps.auth, deps.logger, deps.requestContext))
    .use(deps.rateLimit === null ? passThrough : rateLimitByUser(deps.rateLimit))
    // `/x/:id/*` también calza con `/x/:id` en Hono: una sola vez por prefijo (una lectura).
    .use("/listings/:id/*", ownership.listing)
    // Un post es de su corredor o marca (F9-T10): lo ajeno es 404, también sus subidas.
    .use("/posts/:id/*", ownership.post)
    .use("/plans/:id/*", ownership.plan)
    .use("/content-runs/:id/*", ownership.contentRun)
    .use("/contents/:id/*", ownership.content)
    .use("/publications/:id/*", ownership.publication)
    // `/imports/uploads` (spec F8 §4.4) también calza con `/imports/:id`: no es una carga.
    .use("/imports/:id/*", (c, next) =>
      c.req.param("id") === "uploads" ? next() : ownership.importRun(c, next),
    )
    .use("/leads/:id/*", ownership.lead)
    .use("/accounts/:id/*", ownership.account)
    .use("/brokers/:id/*", ownership.broker)
    .use("/instagram/conversations/:id/*", ownership.igConversation)
    // El chequeo del proveedor (F8-T11): solo que el proceso responde, sin base ni R2. Así una base
    // despertando no saca la API del balanceo de Fly (`/health` puede tardar hasta 25 s).
    .get("/health/live", (c) => c.json({ status: "ok" as const }, 200))
    .get("/health", async (c) => {
      // El detalle solo para el administrador (spec F7 §4.3); los demás, el estado y el modo.
      const admin = c.get("auth")?.user.role === "admin";
      // Sin sesión de administrador, el informe se reutiliza 5 s: así `/health` no se usa para
      // mantener la base despierta ni para gastar operaciones de R2 (revisión del 29-dic, B4).
      const cached = admin ? undefined : publicHealth;
      if (cached !== undefined && Date.now() - cached.at < PUBLIC_HEALTH_TTL_MS) {
        return c.json(cached.body, 200);
      }
      const report = await runHealth({
        checks: deps.checks,
        publishMode: deps.publishMode,
        version: deps.version,
        ...(deps.checkTimeoutMs === undefined ? {} : { timeoutMs: deps.checkTimeoutMs }),
        ...(admin && deps.healthDetails !== undefined ? { details: deps.healthDetails } : {}),
      });
      // Siempre 200: el estado va en el cuerpo (`ok` o `degraded`).
      const environment = deps.environment === undefined ? {} : { environment: deps.environment };
      const body = admin
        ? { ...report, ...environment }
        : { status: report.status, publishMode: report.publishMode, ...environment };
      if (!admin)
        publicHealth = { at: Date.now(), body: body as NonNullable<typeof publicHealth>["body"] };
      return c.json(body, 200);
    })
    .route("/auth", authRoutes(deps))
    .route("/users", userRoutes(deps))
    // Encadenadas con `.route()`, así `AppType` conserva el esquema de cada ruta (ADR-0011).
    .route("/listings", listingRoutes({ ...deps, statusChange: operationDeps(publicationDeps) }))
    // F13 §4.5 (ADR-0050): el recorrido 3D propio de la propiedad.
    .route("/listings", listingTourRoutes(deps))
    .route("/listings", listingContentRoutes(contentDeps))
    .route("/listings", listingPublicationRoutes(publicationDeps))
    .route("/publications", publicationRoutes(publicationDeps))
    .route("/content-runs", contentRunRoutes(deps))
    .route("/contents", contentRoutes(contentDeps))
    .route("/brokers", brokerRoutes(deps))
    .route("/brokers", editorialProfileRoutes(deps))
    // F9.5-T27: aprobar la semana y la lista para publicar a diario de una marca.
    .route("/brokers", brandWeekRoutes({ ...deps, ...workerDetails }))
    // F9.7 (ADR-0043): el conocimiento de la marca y sus propuestas.
    .route("/brokers", brandKnowledgeRoutes(deps))
    .route("/brokers", cardStyleRoutes(deps))
    // F10: los leads de un corredor, un lead por id y el webhook público de ManyChat.
    .route("/brokers", brokerLeadRoutes(deps))
    .route("/leads", leadRoutes(deps))
    .route("/webhooks", leadWebhookRoutes(deps))
    // F13 etapa 2 (ADR-0049): el webhook de Instagram y las rutas de las respuestas.
    .route("/webhooks", instagramWebhookRoutes(deps))
    .route("/listings", listingInstagramRoutes(deps))
    .route("/accounts", accountRepliesRoutes(deps))
    .route("/brokers", brokerInstagramRoutes(deps))
    .route("/instagram", instagramConversationRoutes(deps))
    // F13 (ADR-0047): la página pública de una propiedad, sin sesión y con su límite de pedidos.
    .route("/public", publicListingRoutes(deps))
    .route("/posts", postRoutes(deps))
    .route("/posts", postCardTextRoutes(deps))
    .route("/plans", planRoutes(deps))
    .route("/music", musicRoutes(deps))
    .route("/schedule", scheduleRoutes(publicationDeps))
    .route(
      "/",
      trackingRoutes({
        ...deps,
        ...(deps.healthDetails?.backupStatus === undefined
          ? {}
          : { backupStatus: deps.healthDetails.backupStatus }),
        ...workerDetails,
      }),
    )
    .route("/usage", usageRoutes(deps))
    .route("/imports", importRoutes(deps))
    .route(
      "/accounts",
      accountRoutes({
        ...deps,
        // X (F9-T16) y TikTok (F9-T26): el refresco a pedido renueva con la misma función que el
        // intento. Sin el par de la app de una red, una cuenta suya a la que le toca es
        // TOKEN_REFRESH_NOT_CONFIGURED (503) sin llamar ni cambiarla.
        refreshers: tokenRefreshers,
        // F9.8: desconectar YouTube revoca el acceso en Google.
        revokers: { youtube: deps.youtube.auth },
        stateHash: (nonce) => deps.auth.tokens.hash(nonce),
        instagram: deps.instagram.auth,
        instagramOAuth: deps.instagram.oauthConfigured && deps.instagram.secureCookie,
      }),
    )
    .route("/oauth", oauthRoutes({ ...deps, stateHash: (nonce) => deps.auth.tokens.hash(nonce) }))
    .route(
      "/oauth/linkedin",
      linkedinOAuthRoutes({ ...deps, stateHash: (nonce) => deps.auth.tokens.hash(nonce) }),
    )
    .route("/meta", metaRoutes(deps));
  app.onError(createErrorHandler(deps.logger));
  app.notFound(notFoundHandler);
  return app;
}

/** Tipo de la API para el cliente RPC (`hc<AppType>`) de la CLI y el panel. */
export type AppType = ReturnType<typeof createApp>;

/**
 * La app montada bajo `/api` (spec F8 §4.3, ADR-0024), como la sirve `server.ts` en los dos modos:
 * el panel llama a `/api/...` (por Vite en el Mac, del mismo origen en el servidor) y la CLI a
 * `<dirección>/api/...`. `AppType` no cambia: el cliente `hc` recibe la dirección con el prefijo.
 * Un `/api/x` que no existe responde el 404 JSON de la app.
 */
export function mountApi(app: AppType) {
  const root = new Hono().route(API_PREFIX, app);
  root.notFound(notFoundHandler);
  return root;
}
