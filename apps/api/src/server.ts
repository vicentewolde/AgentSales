import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createErrorThrottle,
  createIgsidHasher,
  createLogger,
  createMetaUserIdHasher,
  createPasswordHasher,
  createSecretBox,
  createSecretTokens,
  createSignedRequestVerifier,
  createStateSigner,
  createTotpProvider,
  createWebhookSignatureVerifier,
  findWorkspaceRoot,
  KEY_PURPOSES,
  loadAppEnvFile,
  loadEnv,
  marketplaceAutomationEnabled,
  panelUrlOf,
  resolveBackupDir,
  verifyTokenMatches,
  withoutBackupCredentials,
  withoutImageAiKey,
} from "@agentsales/config";
import {
  ALL_SCOPE,
  brokersNeedingApiKey,
  editorialProfilesWithKnowledge,
  liveEnabledBrokers,
  WORKER_HEARTBEAT_LOOKBACK,
} from "@agentsales/core";
import {
  createBrandKnowledgeRepository,
  createBrokerPurgeRepository,
  createBrokerRepository,
  createCardStyleRepository,
  createContentRepository,
  createContentRunRepository,
  createDb,
  createEditorialProfileRepository,
  createFieldDefinitionRepository,
  createImportRunRepository,
  createInstagramReplyRepository,
  createInvitationRepository,
  createKnowledgeProposalRepository,
  createLeadRepository,
  createLeadWebhookKeyRepository,
  createListingLock,
  createListingPageRepository,
  createListingRepository,
  createLoginChallengeRepository,
  createMediaRepository,
  createMetaDeletionRepository,
  createOAuthStateRepository,
  createPlanRunRepository,
  createPlatformAccountRepository,
  createPlatformCatalogRepository,
  createPostCardTextRepository,
  createPostImageRunRepository,
  createPostLock,
  createPostRepository,
  createPostUploadRepository,
  createPublicationRepository,
  createSessionRepository,
  createTourSceneRepository,
  createUserRepository,
  createWorkerHeartbeatRepository,
  readServerVersion,
  toPgConnectionString,
} from "@agentsales/db";
import {
  BROKER_TEMPLATE_PATH,
  readBrokerWorkbook,
  writeBrokerTemplate,
} from "@agentsales/importers";
// La subruta: sharp solo para el logo, sin ffmpeg ni el navegador del resto del paquete.
import { renderStyledCard } from "@agentsales/media/cards";
import { createLogoNormalizer } from "@agentsales/media/logo";
import { createTourSceneHeadReader } from "@agentsales/media/splat";
import {
  createInstagramAuth,
  createInstagramMessaging,
  createMercadoLibreAuth,
  createMercadoLibreItems,
  MERCADOLIBRE_API_TIMEOUT_MS,
} from "@agentsales/publishers";
// La subruta de Discord (F9-T14): solo el cliente del webhook, para conectarlo sin publicar.
import { createDiscordWebhooks } from "@agentsales/publishers/discord";
import { createPixabayStock } from "@agentsales/publishers/images";
// La subruta de LinkedIn (F9-T15): solo su OAuth, para conectar el perfil sin publicar.
import { createLinkedInAuth } from "@agentsales/publishers/linkedin";
import { createTikTokAuth } from "@agentsales/publishers/tiktok";
import { createPkcePair, createXAuth } from "@agentsales/publishers/x";
import { createYouTubeAuth } from "@agentsales/publishers/youtube";
import {
  BACKGROUND_JOBS,
  checkQueueSchema,
  createJobQueue,
  nextPendingJobAt,
} from "@agentsales/queue";
import { createR2Storage, r2BucketOrigin } from "@agentsales/storage";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { API_PREFIX } from "./access.js";
import { createApp } from "./app.js";
import { backupStatusReader } from "./backup-status.js";
import { createApiOperations } from "./portal.js";
import { clientIpResolver, createRateLimiter } from "./rate-limit.js";
import { createRequestContext } from "./request-context-node.js";
import { instagramStartUrlOf, oauthStartUrlOf } from "./routes/oauth.js";
import { publicListingMeta } from "./routes/public-listings.js";
import { internetAccess, localAccess } from "./security.js";
import { createServerApp } from "./server-app.js";
import { readApiVersion } from "./version.js";
import {
  createNextWorkAt,
  isWritingRequest,
  wakingQueue,
  workerWakeFromEnv,
} from "./worker-wake.js";

const HEALTHCHECK_PATH = "_healthcheck/ping";
/** Mayor que el tope de un check de `/health` (25 s), para dejar terminar lo que está en curso. */
const SHUTDOWN_TIMEOUT_MS = 30_000;

// `ENV_FILE` es solo para los scripts (spec F8, D12): aquí se rechaza.
loadAppEnvFile();
// El token del bucket de respaldos es solo del worker (spec F8 §4.9, D13): la API lo quita de su
// configuración y de su entorno al arrancar (en Fly los secretos llegan a los dos procesos).
// La clave de la IA de imágenes también es solo del worker (F9.5-T25): la API sabe si está.
const { env, imageAiConfigured } = withoutImageAiKey(withoutBackupCredentials(loadEnv()));
// En internet (spec F8 §4.2): el host, el panel y los orígenes salen de `PUBLIC_URL`; sin ella, el Mac.
const publicUrl = env.PUBLIC_URL;
const https = publicUrl?.startsWith("https://") ?? false;
const logger = createLogger({
  level: env.LOG_LEVEL,
  pretty: env.NODE_ENV !== "production",
  name: "api",
});

const database = createDb(env.DATABASE_URL, {
  onError: (error) => logger.warn({ err: error }, "conexión inactiva cerrada por la base de datos"),
});
const storage = createR2Storage({
  accountId: env.R2_ACCOUNT_ID,
  accessKeyId: env.R2_ACCESS_KEY_ID,
  secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  bucket: env.R2_BUCKET,
  signedUrlTtlSeconds: env.SIGNED_URL_TTL_SECONDS,
});

// La API solo encola (ADR-0005): pg-boss arranca en el primer `enqueue`, así la API levanta aunque
// el esquema `pgboss` no exista. Sus errores de fondo se resumen, como en el worker.
const queueErrors = createErrorThrottle(logger, "error de la cola (pg-boss)");
const queue = createJobQueue({
  connectionString: toPgConnectionString(env.DATABASE_URL),
  onError: (error) => queueErrors.report(error),
});
// Un solo `SecretBox` para toda la API: el candado y (desde T13) el repositorio de cuentas cifran y
// descifran con la clave derivada de APP_ENCRYPTION_KEY (F3-T02).
const secretBox = createSecretBox(env.APP_ENCRYPTION_KEY);

// `/health` (F6-T14): la versión de Postgres que lee el check de la base (también es el ping) y el
// estado del último respaldo: en su carpeta (fuera del proyecto; la API solo lee el archivo de estado)
// o, con el respaldo en R2 (F8-T13), en `system/` del bucket principal.
let serverVersion: string | null = null;
const brokers = createBrokerRepository(database.db);
// El precio y el tope de las imágenes con IA (F9.5-T25), de la configuración.
const imageAiPricing = {
  priceUsd: env.IMAGE_AI_PRICE_USD,
  monthlyCapUsd: env.IMAGE_AI_MONTHLY_CAP_USD,
};
const users = createUserRepository(database.db);
// F9.7 (ADR-0043): el conocimiento de la marca (lo envuelve el perfil editorial, abajo).
const brandKnowledge = createBrandKnowledgeRepository(database.db);
const workerHeartbeats = createWorkerHeartbeatRepository(database.db);
const publications = createPublicationRepository(database.db);
// La API enciende el worker detenido cuando hay trabajo (ADR-0044): al encolar y con un temporizador
// que mira la base solo con el worker detenido. Sin FLY_WORKER_WAKE_TOKEN o FLY_APP_NAME, nada.
const workerWake = workerWakeFromEnv(env, {
  nextWorkAt: createNextWorkAt({
    pendingJobAt: () =>
      nextPendingJobAt(
        { executeSql: (text, values) => database.db.$client.query(text, values) },
        { ignore: BACKGROUND_JOBS },
      ),
    publications,
    heartbeats: workerHeartbeats,
  }),
  logger,
});
const backupStatus = backupStatusReader(
  env.BACKUP_TARGET === "r2"
    ? { target: "r2", storage }
    : {
        target: "local",
        dir: resolveBackupDir(env.BACKUP_DIR, {
          homeDir: homedir(),
          workspaceRoot: findWorkspaceRoot(),
        }),
      },
);

const access =
  publicUrl === undefined ? localAccess(env.API_PORT, env.WEB_PORT) : internetAccess(publicUrl);
// El modo del servidor (`PUBLISH_MODE`, ADR-0036): la API lo combina con la marca de cada pedido
// (`effectivePublishMode`); aquí solo se entrega y se dice en el log del arranque.
const serverMode = env.PUBLISH_MODE;

// Límites por IP y por usuario (spec F8 §4.8): la IP de `CLIENT_IP_HEADER` (en Fly,
// `Fly-Client-IP`) o la del socket; nunca `X-Forwarded-For` sin configurarla. Los mismos para la API
// y para la página pública `/p/:slug` del panel (F13).
const rateLimit = {
  limiter: createRateLimiter(),
  clientIp: clientIpResolver(env.CLIENT_IP_HEADER, (c) => getConnInfo(c).remote.address),
};
// F13 (ADR-0047): la página pública de cada propiedad (la API y las etiquetas Open Graph).
const listingPages = createListingPageRepository(database.db);
// F13 §4.5 (ADR-0050): las vistas del recorrido 3D propio.
const tourScenes = createTourSceneRepository(database.db);
const media = createMediaRepository(database.db);

const app = createApp({
  // Usuarios y sesiones (F7, ADR-0021): `scrypt` y los tokens de config; la cookie `Secure` llega
  // con HTTPS en F8.
  auth: {
    users,
    sessions: createSessionRepository(database.db),
    invitations: createInvitationRepository(database.db),
    brokers,
    hasher: createPasswordHasher(),
    tokens: createSecretTokens(),
    // El doble factor (spec F8 §4.8): TOTP con `node:crypto` y la clave cifrada con su propio
    // propósito (no abre las credenciales de las cuentas).
    loginChallenges: createLoginChallengeRepository(database.db),
    totp: createTotpProvider(),
    totpBox: createSecretBox(env.APP_ENCRYPTION_KEY, KEY_PURPOSES.totp),
    // Con HTTPS, la cookie `__Host-` y `Secure` (spec F8 §4.3).
    secureCookie: https,
  },
  oauthStates: createOAuthStateRepository(database.db),
  requestContext: createRequestContext(),
  checks: {
    // Se guarda la última leída (no se borra antes): dos `/health` a la vez nunca la ven en `null`
    // por el otro; si la base no responde, el reporte la informa `null` igual (check en falla).
    db: async () => {
      serverVersion = await readServerVersion(database.db);
    },
    // `head` devuelve null si el objeto no existe: basta con que no lance.
    storage: async () => {
      await storage.head(HEALTHCHECK_PATH);
    },
    // Solo lee el catálogo, sin pg-boss: `ok` es que la cola se inicializó alguna vez.
    queue: () => checkQueueSchema(database.db),
  },
  listings: createListingRepository(database.db),
  // F13 (ADR-0047): la página pública de cada propiedad.
  listingPages,
  tourScenes,
  readTourSceneHead: createTourSceneHeadReader(storage),
  brokers,
  media,
  fieldDefinitions: createFieldDefinitionRepository(database.db),
  storage,
  // El logo y la planilla de un corredor (F7-T14).
  logos: createLogoNormalizer(),
  sha256Bytes: (bytes) => createHash("sha256").update(bytes).digest("hex"),
  brokerTemplate: (broker) =>
    writeBrokerTemplate(join(findWorkspaceRoot(), BROKER_TEMPLATE_PATH), broker),
  // Crear un corredor desde una planilla (F9.5-T16): solo la hoja Corredor, sin guardar.
  readBrokerTemplate: readBrokerWorkbook,
  importRuns: createImportRunRepository(database.db),
  contentRuns: createContentRunRepository(database.db),
  contents: createContentRepository(database.db),
  lock: createListingLock(database.db, { secretBox }),
  posts: createPostRepository(database.db),
  // Leads (F10): cifrados con la clave del servidor; el webhook guarda solo el hash del secreto.
  leads: createLeadRepository(database.db, secretBox),
  leadWebhookKeys: createLeadWebhookKeyRepository(database.db),
  leadSecrets: {
    randomSecret: () => randomBytes(32).toString("base64url"),
    hash: (secret) => createHash("sha256").update(secret).digest("hex"),
    safeEqual: (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
  },
  postLock: createPostLock(database.db, { secretBox }),
  // F13 etapa 2 (ADR-0049): las respuestas en Instagram, cifradas con la clave del servidor, y el
  // webhook de Meta: la firma con la clave de la app de Instagram o la de Meta (cuál firma es la
  // prueba R0), el «Verify Token» y el HMAC del IGSID.
  igReplies: createInstagramReplyRepository(database.db, secretBox),
  igMessaging: createInstagramMessaging(),
  igWebhook: {
    verifySignature: createWebhookSignatureVerifier([
      env.INSTAGRAM_APP_SECRET,
      env.FACEBOOK_APP_SECRET,
    ]),
    verifyToken: (presented) => verifyTokenMatches(env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN, presented),
    hashIgsid: createIgsidHasher(env.APP_ENCRYPTION_KEY),
  },
  postUploads: createPostUploadRepository(database.db),
  // F9.7 (ADR-0043): el perfil trae el conocimiento de la marca al leerlo (lo ve la IA y la revisión).
  editorialProfiles: editorialProfilesWithKnowledge(
    createEditorialProfileRepository(database.db),
    brandKnowledge,
  ),
  brandKnowledge,
  knowledgeProposals: createKnowledgeProposalRepository(database.db),
  cardStyles: createCardStyleRepository(database.db),
  cardTexts: createPostCardTextRepository(database.db),
  // La lámina de muestra del estilo (F9.7 B4): sharp, sin navegador.
  cardStylePreview: async ({ style, brandName, detail, theme, composition, format }) =>
    (
      await renderStyledCard(
        {
          role: "cover",
          text: `${brandName}, con su estilo`,
          subtitle: "Así se ven las láminas de tus posts.",
          detail,
          position: 1,
          total: 3,
          items: [
            { label: "01", text: "Un punto del post" },
            { label: "02", text: "Otro punto" },
            { label: "03", text: "Y uno más" },
          ],
        },
        { brandName, primaryColor: "#000000", secondaryColor: "#ffffff", logo: null },
        { style, theme, composition },
        format,
      )
    ).png,
  // Los planes de ideas (F9-T21): la API los pide y lee; el worker los corre (`content.plan`).
  planRuns: createPlanRunRepository(database.db),
  // Conseguir imágenes para un post (F9.5-T25): la API busca en la biblioteca y pide; el worker
  // descarga y genera (`post.image`). Sin la clave, esa fuente dice qué falta.
  postImageRuns: createPostImageRunRepository(database.db),
  imageSources: {
    stock: env.PIXABAY_API_KEY ? createPixabayStock({ apiKey: env.PIXABAY_API_KEY }) : null,
    ai: imageAiConfigured ? imageAiPricing : null,
  },
  imageAiPricing,
  publications,
  platformAccounts: createPlatformAccountRepository(database.db, { secretBox }),
  instagram: {
    // Sin el par de la app, `/me` (conectar con el token del panel) funciona igual; solo el canje
    // del OAuth lo necesita, y `/oauth/instagram/start` vuelve al panel con INSTAGRAM_NOT_CONFIGURED.
    auth: createInstagramAuth({
      appId: env.INSTAGRAM_APP_ID ?? "",
      appSecret: env.INSTAGRAM_APP_SECRET ?? "",
      redirectUri: env.INSTAGRAM_REDIRECT_URI,
    }),
    oauthConfigured: Boolean(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET),
    secureCookie: env.INSTAGRAM_REDIRECT_URI.startsWith("https://"),
  },
  // Conectar un webhook lo lee en Discord sin publicar (tope de 10 s: el operador espera).
  discord: createDiscordWebhooks({ timeoutMs: 10_000 }),
  // X (F9-T16): OAuth 2.0 con PKCE y el refresco a pedido. Sin el par de la app, `/oauth/x/start`
  // vuelve al panel con X_NOT_CONFIGURED sin llamar. El canje y el refresco tienen tope de 10 s.
  x: {
    auth: createXAuth({
      clientId: env.X_CLIENT_ID ?? "",
      clientSecret: env.X_CLIENT_SECRET ?? "",
      redirectUri: env.X_REDIRECT_URI,
    }),
    configured: Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET),
    secureCookie: env.X_REDIRECT_URI.startsWith("https://"),
    pkce: createPkcePair,
    // En el host de la vuelta: la cookie firmada con el verificador distingue `127.0.0.1`.
    startUrl: instagramStartUrlOf(env.X_REDIRECT_URI),
  },
  // LinkedIn (F9-T15): sin el par de la app, el inicio vuelve al panel con LINKEDIN_NOT_CONFIGURED
  // sin llamar. Tope de 10 s: el operador espera la vuelta.
  linkedin: {
    auth: createLinkedInAuth({
      clientId: env.LINKEDIN_CLIENT_ID ?? "",
      clientSecret: env.LINKEDIN_CLIENT_SECRET ?? "",
      redirectUri: env.LINKEDIN_REDIRECT_URI,
      timeoutMs: 10_000,
    }),
    configured: Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET),
    secureCookie: env.LINKEDIN_REDIRECT_URI.startsWith("https://"),
    startUrl: instagramStartUrlOf(env.LINKEDIN_REDIRECT_URI),
  },
  // TikTok (F9-T26): Login Kit con la vuelta automática. Sin el par de la app, el inicio vuelve
  // al panel con TIKTOK_NOT_CONFIGURED y el refresco a pedido no renueva. La renovación tiene su
  // propio tope de 10 s.
  tiktok: {
    auth: createTikTokAuth({
      clientKey: env.TIKTOK_CLIENT_KEY ?? "",
      clientSecret: env.TIKTOK_CLIENT_SECRET ?? "",
      redirectUri: env.TIKTOK_REDIRECT_URI,
    }),
    configured: Boolean(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET),
    secureCookie: env.TIKTOK_REDIRECT_URI.startsWith("https://"),
    startUrl: oauthStartUrlOf(env.TIKTOK_REDIRECT_URI),
  },
  // YouTube (F9.8, ADR-0045): el OAuth de Google, solo para las marcas propias. Sin el par de la
  // app, el inicio vuelve al panel con YOUTUBE_NOT_CONFIGURED y el refresco a pedido no renueva.
  // Revocar al desconectar no necesita el par.
  youtube: {
    auth: createYouTubeAuth({
      clientId: env.YOUTUBE_CLIENT_ID ?? "",
      clientSecret: env.YOUTUBE_CLIENT_SECRET ?? "",
      redirectUri: env.YOUTUBE_REDIRECT_URI,
    }),
    configured: Boolean(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET),
    secureCookie: env.YOUTUBE_REDIRECT_URI.startsWith("https://"),
    startUrl: oauthStartUrlOf(env.YOUTUBE_REDIRECT_URI),
  },
  mercadoLibre: {
    // Sin el par de la app, conectar responde MERCADOLIBRE_NOT_CONFIGURED sin llamar (el canje
    // mandaría un secret vacío). Tope de 10 s: el operador espera la respuesta (spec F4 §4.3).
    auth: createMercadoLibreAuth({
      appId: env.ML_APP_ID ?? "",
      clientSecret: env.ML_CLIENT_SECRET ?? "",
      redirectUri: env.ML_REDIRECT_URI,
      timeoutMs: MERCADOLIBRE_API_TIMEOUT_MS,
    }),
    configured: Boolean(env.ML_APP_ID && env.ML_CLIENT_SECRET),
    redirectUri: env.ML_REDIRECT_URI,
    // Con el dominio (HTTPS) la vuelta es automática, con la cookie `__Host-` (spec F8 §4.3, T19).
    secureCookie: https,
  },
  // Pausar, reactivar, cerrar y el sync de Portal (F4-T19) y actualizar (F6-T07, con el catálogo
  // guardado en la base): 10 s por llamada, sin envolver.
  operationsFor: createApiOperations(
    createMercadoLibreItems,
    createPlatformCatalogRepository(database.db),
  ),
  oauthState: createStateSigner(env.APP_ENCRYPTION_KEY),
  // Las vueltas de Meta (spec F8 §4.11): la firma con la clave de la app de Instagram o la de la
  // app de Meta (cuál firma no está verificado); sin ninguna, toda vuelta responde 400.
  verifyMetaSignature: createSignedRequestVerifier([
    env.INSTAGRAM_APP_SECRET,
    env.FACEBOOK_APP_SECRET,
  ]),
  hashMetaUserId: createMetaUserIdHasher(env.APP_ENCRYPTION_KEY),
  metaDeletion: createMetaDeletionRepository(database.db),
  // Borrar un corredor (F9.5-T14, ADR-0035): la base en una transacción; R2 después, con `storage`.
  brokerPurge: createBrokerPurgeRepository(database.db),
  // El host del panel debe ser el mismo de la URI de retorno (la cookie distingue `localhost`).
  panelUrl: panelUrlOf(env),
  instagramStartUrl: instagramStartUrlOf(env.INSTAGRAM_REDIRECT_URI),
  queue: wakingQueue(queue, workerWake),
  // Las cargas suben directo a R2 (spec F8 §4.4, ADR-0025): la API solo firma y revisa.
  newId: randomUUID,
  maxUploadBytes: env.MAX_IMPORT_UPLOAD_MB * 1024 * 1024,
  maxVideoBytes: env.MAX_VIDEO_MB * 1024 * 1024,
  publishMode: serverMode,
  environment: env.NODE_ENV === "production" ? "production" : "development",
  // Marketplace (spec F5 §4.6 y §4.7): el límite diario y si se puede convertir la UF.
  marketplace: {
    dailyLimit: env.MARKETPLACE_DAILY_LIMIT,
    ufConfigured: env.BCCH_API_TOKEN !== undefined,
  },
  // En producción, Marketplace se publica a mano: el formulario automático no corre (F8-T20, D4).
  marketplaceAutomation: marketplaceAutomationEnabled(env),
  version: readApiVersion(),
  healthDetails: {
    serverVersion: () => serverVersion,
    backupStatus,
    // Con `pnpm dev` la API y el worker reciben el mismo `PUBLISH_MODE` (spec F6 §4.10).
    autoPublishBrokers: async () =>
      (await brokers.list(ALL_SCOPE))
        .filter((broker) => broker.autoPublish)
        .map((broker) => broker.slug),
    // Las marcas con el modo en vivo encendido (F9.5-T22, ADR-0036): solo publican de verdad si el
    // servidor también está en `live`.
    liveBrokers: async () =>
      liveEnabledBrokers(await brokers.list(ALL_SCOPE)).map((broker) => broker.slug),
    // Los corredores no propios usan la API de Anthropic (spec F7 §4.7): sin la clave, sus textos
    // fallarán en el worker (que lee el mismo `.env` con `pnpm dev`).
    llmKeyMissingBrokers: async () =>
      brokersNeedingApiKey(await brokers.list(ALL_SCOPE), {
        provider: env.LLM_PROVIDER,
        hasApiKey: (env.ANTHROPIC_API_KEY ?? "") !== "",
      }),
    // Los administradores sin el doble factor (F8-T15): `doctor` recomienda activarlo.
    adminsWithoutTotp: async () =>
      (await users.list())
        .filter((u) => u.role === "admin" && u.disabledAt === null && u.totpEnabledAt === null)
        .map((u) => u.email),
    // El latido del worker (F8-T12): si está encendido y desde cuándo.
    workerHeartbeats: () => workerHeartbeats.listLatest(WORKER_HEARTBEAT_LOOKBACK),
    // Si el worker se apaga solo y lo enciende el horario (F9.5-T24): la API y el worker leen el mismo
    // entorno (`fly.toml` o el `.env` con `pnpm dev`).
    workerIdleExit: env.WORKER_IDLE_EXIT_MINUTES > 0,
  },
  logger,
  access,
  rateLimit,
});

// La API bajo `/api` en los dos modos y, en producción, el panel compilado del mismo origen.
const serverApp = createServerApp(app, {
  ...(env.NODE_ENV === "production"
    ? { panelDir: join(findWorkspaceRoot(), "apps/web/dist") }
    : {}),
  storageOrigin: r2BucketOrigin({ accountId: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET }),
  https,
  allowedHosts: access.allowedHosts,
  publicPage: {
    meta: (slug) => publicListingMeta({ listingPages, brokers, media, tourScenes, storage }, slug),
    rateLimit,
  },
});

// Un pedido que escribe (programar, aprobar la semana…) puede dejar trabajo para más tarde: el
// temporizador que enciende el worker revisa pronto (ADR-0044).
const fetchAndPoke: typeof serverApp.fetch = async (request, ...rest) => {
  const response = await serverApp.fetch(request, ...rest);
  if (isWritingRequest(request.method, response.status)) workerWake.poke();
  return response;
};

const server = serve(
  { fetch: fetchAndPoke, port: env.API_PORT, hostname: env.API_HOST },
  (info) => {
    logger.info({ url: `http://${env.API_HOST}:${info.port}${API_PREFIX}` }, "API escuchando");
    if (serverMode === "live") {
      logger.warn(
        "PUBLISH_MODE=live: el servidor permite publicar de verdad, pero solo las marcas con el modo en vivo encendido (ADR-0036) lo hacen",
      );
    } else {
      logger.info("PUBLISH_MODE=dry-run: no se publica nada de verdad");
    }
  },
);

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    logger.error(
      `El puerto ${env.API_PORT} está ocupado: ¿otra API corriendo? Cambia API_PORT o ciérrala.`,
    );
  } else {
    logger.error({ err: error }, "el servidor HTTP falló");
  }
  process.exit(1);
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, "apagando la API");
  const force = setTimeout(() => {
    logger.error("el apagado tardó demasiado; se cierran las conexiones y se fuerza la salida");
    if ("closeAllConnections" in server) {
      server.closeAllConnections();
    }
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();
  // `close` deja de aceptar conexiones y espera a las activas; las ociosas las cierra Node.
  server.close((error) => {
    if (error) {
      logger.warn({ err: error }, "el servidor ya estaba cerrado");
    }
    queueErrors.dispose();
    workerWake.stop();
    Promise.all([queue.stop(), database.close()])
      .catch((closeError: unknown) =>
        logger.error({ err: closeError }, "error al cerrar la cola o la base"),
      )
      .finally(() => process.exit(0));
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
