import {
  AppError,
  assertYouTubeAllowed,
  type BrokerRepository,
  type ConnectAccountDeps,
  can,
  connectAccount,
  connectMercadoLibreAccount,
  connectTikTokAccount,
  connectXAccount,
  connectYouTubeAccount,
  type InstagramAuth,
  isAppError,
  type MercadoLibreAuth,
  type OAuthStateRepository,
  type PlatformAccountRepository,
  type TikTokAuth,
  X_OAUTH_SCOPES,
  type XAuth,
  type YouTubeAuth,
} from "@agentsales/core";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { type AppEnv, requireAuth } from "../auth.js";
import { instagramOAuthStartQuerySchema, oauthStartQuerySchema } from "../contracts/index.js";
import type { AppLogger } from "../logger.js";
import { validated } from "../validation.js";

/** Compara dos textos en tiempo constante (sin `node:crypto`: este módulo entra en `AppType`). */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Cookie del `state` del OAuth de Instagram (sin HTTPS, la de F3). */
export const OAUTH_STATE_COOKIE = "agentsales_oauth_state";

/**
 * El nombre de la cookie del `state` de Instagram (spec F8 §4.3): con HTTPS, `__Host-` (el navegador
 * la exige `Secure`, `Path=/` y sin `Domain`) y una por proveedor (`_ig`; la de Mercado Libre llega
 * con F8-T19), para que dos conexiones no se pisen.
 */
export const instagramStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_ig" : OAUTH_STATE_COOKIE;
/**
 * La cookie del `state` de Mercado Libre (spec F8 §4.3, T19): la pone `authorize-url`, y la vuelta
 * la exige igual al `state` de la URL. Con HTTPS, `__Host-agentsales_oauth_ml`; sin él, la de
 * desarrollo. Una por proveedor: dos conexiones no se pisan.
 */
export const mercadoLibreStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_ml" : "agentsales_oauth_state_ml";
/**
 * La cookie del `state` de LinkedIn (spec F9 §4.7, F9-T15): con HTTPS, `__Host-agentsales_oauth_li`;
 * sin él, la de desarrollo. Una por proveedor.
 */
export const linkedinStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_li" : "agentsales_oauth_state_li";

/**
 * La cookie del `state` de TikTok (F9-T26, spec F9 §4.7): la pone `/oauth/tiktok/start` y la vuelta
 * la exige igual al `state` de la URL. Con HTTPS, `__Host-agentsales_oauth_tt`; sin él, la de
 * desarrollo. Una por proveedor: dos conexiones no se pisan.
 */
export const tiktokStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_tt" : "agentsales_oauth_state_tt";

/**
 * La cookie del `state` de YouTube (F9.8, como TikTok): la pone `/oauth/youtube/start` y la vuelta
 * la exige igual al `state` de la URL. Con HTTPS, `__Host-agentsales_oauth_yt`; sin él, la de
 * desarrollo.
 */
export const youtubeStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_yt" : "agentsales_oauth_state_yt";

/** `Lax` (la vuelta llega desde `auth.mercadolibre.cl`), `Path=/` y sin `Domain`, como la de Instagram. */
export const oauthStateCookieOptions = (secure: boolean) => ({
  path: "/",
  httpOnly: true,
  sameSite: "Lax" as const,
  secure,
});

/** El `state` vale 10 minutos (spec F3 §4.6). */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

/**
 * Firma y verifica el `state` (lo implementa `createStateSigner` de `@agentsales/config`, que la
 * app no importa para no arrastrar Node a `AppType`). `verify` lanza `OAUTH_STATE_INVALID`.
 */
export type OAuthStateSigner = {
  sign(data: Record<string, string>, options: { ttlSeconds: number }): string;
  verify(token: string): Readonly<Record<string, string | number | boolean>>;
};

/**
 * La plataforma que va en el `state` (spec F4 §4.2): el nombre del proveedor del OAuth
 * (`mercadolibre`), no el valor del enum de la cuenta (`portal_inmobiliario`). Cada vuelta rechaza el
 * `state` de la otra.
 */
export const OAUTH_STATE_PLATFORMS = {
  instagram: "instagram",
  mercadolibre: "mercadolibre",
  x: "x",
  linkedin: "linkedin",
  // F9-T26.
  tiktok: "tiktok",
  // F9.8.
  youtube: "youtube",
} as const;
export type OAuthStatePlatform = (typeof OAUTH_STATE_PLATFORMS)[keyof typeof OAUTH_STATE_PLATFORMS];

/**
 * La cookie del OAuth de X (F9-T16, spec F9 §4.7): lleva, **firmados**, el corredor, el nonce del
 * `state` de la URL y el verificador de PKCE (que nunca va en la URL ni en la base). Con HTTPS,
 * `__Host-agentsales_oauth_x`; sin él (el Mac con `http://127.0.0.1`), la de desarrollo.
 */
export const xStateCookieName = (secure: boolean): string =>
  secure ? "__Host-agentsales_oauth_x" : "agentsales_oauth_state_x";

/** La "plataforma" de la cookie firmada de X: otra que la del `state`, así no sirven cruzados. */
const X_PKCE_COOKIE_PLATFORM = "x_pkce";

/** Un verificador de PKCE (RFC 7636): de 43 a 128 caracteres sin reservar. */
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/**
 * Verifica un `state`: firma, vencimiento, la plataforma esperada y, si se pide, el corredor.
 * Devuelve el corredor con el nonce y el vencimiento, o `null` si algo no calza (quien llama
 * responde `OAUTH_STATE_INVALID` sin llamar a la plataforma). El de Instagram se amarra además a una
 * cookie que se borra; los dos sirven una vez (Mercado Libre desde F7, Instagram desde F8-T17: quien
 * llama marca el nonce usado).
 */
export function verifyOAuthStateData(
  signer: OAuthStateSigner,
  state: string,
  expected: { platform: OAuthStatePlatform; broker?: string },
): { broker: string; nonce: string; expiresAt: Date } | null {
  let data: Readonly<Record<string, string | number | boolean>>;
  try {
    data = signer.verify(state);
  } catch {
    return null;
  }
  if (data.platform !== expected.platform || typeof data.broker !== "string") return null;
  if (expected.broker !== undefined && data.broker !== expected.broker) return null;
  if (typeof data.nonce !== "string" || typeof data.exp !== "number") return null;
  return { broker: data.broker, nonce: data.nonce, expiresAt: new Date(data.exp * 1000) };
}

/**
 * Dónde empieza el OAuth (`connect.instagram.startUrl`, F3-T17): en el host de la URI de retorno,
 * porque la cookie del `state` distingue el host, y en su misma ruta con `start` en vez de
 * `callback` (spec F8 §4.3: la API va bajo `/api`, cierra la deuda "tras un prefijo" de F3).
 */
export function instagramStartUrlOf(redirectUri: string): string {
  const url = new URL(redirectUri);
  const path = /\/callback\/?$/.test(url.pathname)
    ? url.pathname.replace(/\/callback\/?$/, "/start")
    : `${url.pathname.replace(/\/$/, "")}/start`;
  return new URL(path, url.origin).toString();
}

/**
 * El inicio de un OAuth en el host y la ruta de su URI de retorno (`…/callback` → `…/start`): el
 * de Instagram (F3-T17) y el de TikTok (F9-T26).
 */
export const oauthStartUrlOf = instagramStartUrlOf;

/**
 * TikTok (F9-T26, spec F9 §4.7): Login Kit con la vuelta automática. `configured` si están
 * `TIKTOK_CLIENT_KEY` y `TIKTOK_CLIENT_SECRET` (sin ellos no se arma la URL ni se canjea);
 * `secureCookie` con HTTPS; `startUrl`, el inicio en el host de `TIKTOK_REDIRECT_URI`.
 */
export type TikTokOAuthDeps = {
  auth: TikTokAuth;
  configured: boolean;
  secureCookie: boolean;
  startUrl: string;
};

/**
 * YouTube (F9.8, ADR-0045): el OAuth de Google. `configured` si están `YOUTUBE_CLIENT_ID` y
 * `YOUTUBE_CLIENT_SECRET`; `secureCookie` con HTTPS; `startUrl`, el inicio en el host de
 * `YOUTUBE_REDIRECT_URI`.
 */
export type YouTubeOAuthDeps = {
  auth: YouTubeAuth;
  configured: boolean;
  secureCookie: boolean;
  startUrl: string;
};

export type OAuthDeps = Omit<ConnectAccountDeps, "instagram"> & {
  brokers: Pick<BrokerRepository, "findBySlug">;
  instagram: {
    auth: InstagramAuth;
    /** Si están `INSTAGRAM_APP_ID` e `INSTAGRAM_APP_SECRET` (sin ellos, el OAuth no puede canjear). */
    oauthConfigured: boolean;
    /** `Secure` en la cookie: cuando la URI de retorno es `https://` (F7). */
    secureCookie: boolean;
  };
  /**
   * Mercado Libre (spec F8 §4.3, T19): la vuelta automática del OAuth. `secureCookie` es si la cookie
   * del `state` va `Secure` (con HTTPS, como la sesión).
   */
  mercadoLibre: { auth: MercadoLibreAuth; configured: boolean; secureCookie: boolean };
  /**
   * X (F9-T16, spec F9 §4.7): OAuth 2.0 con PKCE. `configured` si están `X_CLIENT_ID` y
   * `X_CLIENT_SECRET`; `secureCookie` con una `X_REDIRECT_URI` `https://`; `pkce` arma el verificador
   * y su desafío S256 (con `node:crypto`: lo compone `server.ts`, como la firma del `state`).
   */
  x: {
    auth: Pick<XAuth, "authorizeUrl" | "exchangeCode" | "me">;
    configured: boolean;
    secureCookie: boolean;
    pkce: () => { verifier: string; challenge: string };
  };
  /** `listByBroker`: conectar X conserva el tope de una cuenta anterior del mismo usuario. */
  platformAccounts: Pick<PlatformAccountRepository, "upsertConnected" | "listByBroker">;
  /** TikTok (F9-T26); sin el par de la app, conectar vuelve al panel con `TIKTOK_NOT_CONFIGURED`. */
  tiktok: TikTokOAuthDeps;
  /** YouTube (F9.8); sin el par de la app, conectar vuelve al panel con `YOUTUBE_NOT_CONFIGURED`. */
  youtube: YouTubeOAuthDeps;
  oauthState: OAuthStateSigner;
  /** Los `state` ya usados (spec F8 §4.11): el de Instagram sirve una vez, como el de Mercado Libre. */
  oauthStates: Pick<OAuthStateRepository, "markUsed">;
  /** El hash del nonce que se guarda (SHA-256, el de los tokens de sesión). */
  stateHash: (nonce: string) => string;
  /** La URL absoluta del panel (`http://localhost:<WEB_PORT>`): ahí vuelve el operador. */
  panelUrl: string;
  logger: AppLogger;
};

/**
 * Los permisos de X que faltaron en un `X_PERMISSION_MISSING` (sus `details.missing`), separados por
 * coma, para que el panel diga cuál (no se ven los registros del servidor). Solo nombres de la lista
 * conocida de permisos: nunca datos de la cuenta. `""` si no es ese error o no trae la lista.
 */
export function xMissingScopes(caught: unknown): string {
  if (!isAppError(caught) || caught.code !== "X_PERMISSION_MISSING") return "";
  const missing = (caught.details as { missing?: unknown } | undefined)?.missing;
  if (!Array.isArray(missing)) return "";
  const known: readonly string[] = X_OAUTH_SCOPES;
  return missing.filter((scope): scope is string => known.includes(scope)).join(",");
}

/**
 * Lo que se anota de un canje que falló: el código del error y, si es de la app, sus `details` (lo
 * que dijo la plataforma: el status HTTP, el tipo y el subcódigo; ya van sin tokens ni datos de la
 * petición, y el logger oculta cualquier clave sensible), para poder distinguir en producción una
 * clave secreta equivocada de una dirección de retorno que no coincide o de un código usado. Nunca
 * el código de autorización ni los tokens: no están en el error.
 */
export function failureFields(caught: unknown) {
  if (isAppError(caught)) {
    return caught.details === undefined
      ? { code: caught.code }
      : { code: caught.code, details: caught.details };
  }
  return {
    code: "INTERNAL_ERROR",
    errorName: caught instanceof Error ? caught.name : typeof caught,
  };
}

/**
 * `/oauth/instagram` (spec F3 §4.6): Instagram Login completo, implementado para F7 (con HTTPS) y
 * probado con dobles: en F3, Meta no acepta `http://localhost` y la cuenta se conecta con el token
 * del panel (D4). Las dos rutas responden con redirecciones, y la vuelta siempre termina en el panel
 * (`/cuentas?conectada=instagram` o `?error=<código>`), sin datos de la cuenta en la URL.
 *
 * `/oauth/mercadolibre/callback` (spec F8 §4.3, T19, D20): la vuelta automática de Mercado Libre, sin
 * pegar la dirección. La protegen el `state` firmado (de un solo uso) y su cookie, que puso
 * `authorize-url`; termina en el panel igual (`?conectada=mercadolibre&proveedor=mercadolibre` o
 * `?error=<código>&proveedor=mercadolibre`).
 *
 * `/oauth/tiktok` (F9-T26, spec F9 §4.7): Login Kit de TikTok, como el de Instagram: `start` (con
 * sesión y el permiso `tiktok.connect`: el administrador conecta a cualquiera; un corredor o una
 * marca, solo la suya) firma el `state` con la plataforma y el corredor y lo deja en su cookie
 * `__Host-`; la vuelta lo exige igual a la cookie, vigente, de TikTok y sin usar (de un solo uso),
 * antes de canjear. Termina en el panel (`?conectada=tiktok&proveedor=tiktok` o
 * `?error=<código>&proveedor=tiktok`).
 *
 * `/oauth/youtube` (F9.8, ADR-0045): el OAuth de Google, como TikTok, pero **solo en las marcas
 * propias**: `start` exige sesión, el permiso `youtube.connect` (solo el administrador) y un
 * corredor propio (`operatorOwned`); si no, 403 `FORBIDDEN` (un corredor que el usuario no ve
 * responde como uno que no existe). La vuelta exige el `state` igual a su cookie, vigente, de
 * YouTube y sin usar, y termina en el panel (`?conectada=youtube&proveedor=youtube` o
 * `?error=<código>&proveedor=youtube`).
 */
export function oauthRoutes(deps: OAuthDeps) {
  const toPanel = (params: Record<string, string>) => {
    const url = new URL("/cuentas", deps.panelUrl);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return url.toString();
  };
  // `Path=/` (no la ruta de la vuelta): `__Host-` lo exige, y con el prefijo `/api` la ruta cambia.
  const cookieName = instagramStateCookieName(deps.instagram.secureCookie);
  const cookieOptions = oauthStateCookieOptions(deps.instagram.secureCookie);
  const mlCookieName = mercadoLibreStateCookieName(deps.mercadoLibre.secureCookie);
  const mlCookieOptions = oauthStateCookieOptions(deps.mercadoLibre.secureCookie);
  const toPanelFromMercadoLibre = (params: Record<string, string>) =>
    toPanel({ ...params, proveedor: OAUTH_STATE_PLATFORMS.mercadolibre });
  const xCookieName = xStateCookieName(deps.x.secureCookie);
  const xCookieOptions = oauthStateCookieOptions(deps.x.secureCookie);
  const toPanelFromX = (params: Record<string, string>) =>
    toPanel({ ...params, proveedor: OAUTH_STATE_PLATFORMS.x });

  /**
   * La vuelta de X (F9-T16): el `state` de la URL firmado, vigente y de X; la cookie firmada con el
   * mismo corredor y el nonce de **ese** `state`, de donde sale el verificador de PKCE; y el nonce
   * todavía sin usar (se anota aquí, antes de canjear). `null` si algo no calza: nunca se llama a X.
   */
  const takeXState = async (state: string | undefined, cookie: string | undefined) => {
    if (state === undefined || cookie === undefined) return null;
    const verified = verifyOAuthStateData(deps.oauthState, state, {
      platform: OAUTH_STATE_PLATFORMS.x,
    });
    if (verified === null) return null;
    let sealed: Readonly<Record<string, string | number | boolean>>;
    try {
      sealed = deps.oauthState.verify(cookie);
    } catch {
      return null;
    }
    const verifier = sealed.verifier;
    if (
      sealed.platform !== X_PKCE_COOKIE_PLATFORM ||
      sealed.broker !== verified.broker ||
      typeof sealed.stateNonce !== "string" ||
      !sameText(sealed.stateNonce, verified.nonce) ||
      typeof verifier !== "string" ||
      !PKCE_VERIFIER.test(verifier)
    ) {
      return null;
    }
    if (!(await deps.oauthStates.markUsed(deps.stateHash(verified.nonce), verified.expiresAt))) {
      return null;
    }
    return { broker: verified.broker, verifier };
  };
  const ttSecure = deps.tiktok.secureCookie;
  const ttCookieName = tiktokStateCookieName(ttSecure);
  const ttCookieOptions = oauthStateCookieOptions(ttSecure);
  const toPanelFromTikTok = (params: Record<string, string>) =>
    toPanel({ ...params, proveedor: OAUTH_STATE_PLATFORMS.tiktok });
  const ytSecure = deps.youtube.secureCookie;
  const ytCookieName = youtubeStateCookieName(ytSecure);
  const ytCookieOptions = oauthStateCookieOptions(ytSecure);
  const toPanelFromYouTube = (params: Record<string, string>) =>
    toPanel({ ...params, proveedor: OAUTH_STATE_PLATFORMS.youtube });

  /**
   * El `state` de una vuelta: igual al de su cookie, firmado, vigente, de la plataforma esperada y
   * todavía sin usar (se anota usado aquí, antes de canjear). `null` si algo no calza: nunca se llama
   * a la plataforma.
   */
  const takeState = async (
    state: string | undefined,
    cookie: string | undefined,
    platform: OAuthStatePlatform,
  ) => {
    if (state === undefined || cookie === undefined || !sameText(state, cookie)) return null;
    const verified = verifyOAuthStateData(deps.oauthState, state, { platform });
    if (verified === null) return null;
    return (await deps.oauthStates.markUsed(deps.stateHash(verified.nonce), verified.expiresAt))
      ? verified
      : null;
  };

  return (
    new Hono<AppEnv>()
      .get("/instagram/start", validated("query", instagramOAuthStartQuerySchema), async (c) => {
        const { broker, respuestas } = c.req.valid("query");
        if (!deps.instagram.oauthConfigured) {
          return c.redirect(toPanel({ error: "INSTAGRAM_NOT_CONFIGURED" }), 302);
        }
        const target = await deps.brokers.findBySlug(broker);
        // Un corredor solo conecta el suyo; el de otro responde como uno que no existe (ADR-0022).
        if (target === null || !can(requireAuth(c).user, "instagram.connect", target.id)) {
          return c.redirect(toPanel({ error: "BROKER_NOT_FOUND" }), 302);
        }
        // Con la plataforma: un `state` de Mercado Libre no sirve en esta vuelta (spec F4 §4.2).
        const state = deps.oauthState.sign(
          { platform: OAUTH_STATE_PLATFORMS.instagram, broker },
          { ttlSeconds: OAUTH_STATE_TTL_SECONDS },
        );
        setCookie(c, cookieName, state, {
          ...cookieOptions,
          maxAge: OAUTH_STATE_TTL_SECONDS,
        });
        // F13 etapa 2 (D7): `respuestas=1` pide también comentarios y mensajes; los permisos que la
        // cuenta conceda se guardan al conectar (`meta.permissions`).
        return c.redirect(
          deps.instagram.auth.authorizeUrl(state, { replies: respuestas === "1" }),
          302,
        );
      })
      .get("/instagram/callback", async (c) => {
        const cookie = getCookie(c, cookieName);
        // Un `state` sirve una sola vez: la cookie se borra pase lo que pase.
        deleteCookie(c, cookieName, cookieOptions);
        const { code, state, error } = c.req.query();
        // El operador rechazó en Instagram: no es un error de la app, solo un aviso para el panel.
        if (error !== undefined) return c.redirect(toPanel({ error: "OAUTH_DENIED" }), 302);

        // Sin llamar a Instagram: un `state` ajeno, vencido, de otra plataforma o sin cookie no canjea,
        // y uno ya usado tampoco (deuda de F3: una vuelta repetida, aun con su cookie).
        const verified = await takeState(state, cookie, OAUTH_STATE_PLATFORMS.instagram);
        if (verified === null) return c.redirect(toPanel({ error: "OAUTH_STATE_INVALID" }), 302);
        const { broker } = verified;
        if (code === undefined || code === "") {
          return c.redirect(toPanel({ error: "OAUTH_CODE_MISSING" }), 302);
        }
        // Sin el par de la app, el canje mandaría un `client_secret` vacío: ni se intenta.
        if (!deps.instagram.oauthConfigured) {
          return c.redirect(toPanel({ error: "INSTAGRAM_NOT_CONFIGURED" }), 302);
        }

        try {
          await connectAccount(
            { ...deps, instagram: deps.instagram.auth },
            { broker, grant: { kind: "oauth_code", code }, signal: c.req.raw.signal },
          );
          return c.redirect(toPanel({ conectada: "instagram" }), 302);
        } catch (caught) {
          const fields = failureFields(caught);
          deps.logger.warn(fields, "no se pudo conectar la cuenta de Instagram");
          return c.redirect(toPanel({ error: fields.code }), 302);
        }
      })
      .get("/mercadolibre/callback", async (c) => {
        const cookie = getCookie(c, mlCookieName);
        // Un `state` sirve una sola vez: la cookie se borra pase lo que pase.
        deleteCookie(c, mlCookieName, mlCookieOptions);
        const { code, state, error } = c.req.query();
        // El administrador rechazó en Mercado Libre: solo un aviso para el panel.
        if (error !== undefined)
          return c.redirect(toPanelFromMercadoLibre({ error: "OAUTH_DENIED" }), 302);

        // Sin llamar a Mercado Libre: un `state` ajeno (también el de Instagram), vencido, ya usado o
        // sin su cookie no canjea nada.
        const verified = await takeState(state, cookie, OAUTH_STATE_PLATFORMS.mercadolibre);
        if (verified === null) {
          return c.redirect(toPanelFromMercadoLibre({ error: "OAUTH_STATE_INVALID" }), 302);
        }
        if (code === undefined || code === "") {
          return c.redirect(toPanelFromMercadoLibre({ error: "OAUTH_CODE_MISSING" }), 302);
        }
        // Sin el par de la app, el canje mandaría un secret vacío: ni se intenta.
        if (!deps.mercadoLibre.configured) {
          return c.redirect(toPanelFromMercadoLibre({ error: "MERCADOLIBRE_NOT_CONFIGURED" }), 302);
        }

        try {
          await connectMercadoLibreAccount(
            {
              brokers: deps.brokers,
              platformAccounts: deps.platformAccounts,
              mercadoLibre: deps.mercadoLibre.auth,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            },
            { broker: verified.broker, code, signal: c.req.raw.signal },
          );
          return c.redirect(toPanelFromMercadoLibre({ conectada: "mercadolibre" }), 302);
        } catch (caught) {
          const fields = failureFields(caught);
          deps.logger.warn(fields, "no se pudo conectar la cuenta de Mercado Libre");
          return c.redirect(toPanelFromMercadoLibre({ error: fields.code }), 302);
        }
      })
      // X (F9-T16, spec F9 §4.7): OAuth 2.0 con PKCE. El inicio pide sesión y `x.connect` (un
      // corredor conecta la suya); la vuelta la protegen el `state` firmado de un solo uso y la cookie
      // firmada con el verificador. Las dos terminan en el panel (`?conectada=x&proveedor=x` o
      // `?error=<código>&proveedor=x`), sin datos de la cuenta en la URL.
      .get("/x/start", validated("query", oauthStartQuerySchema), async (c) => {
        const { broker } = c.req.valid("query");
        if (!deps.x.configured) return c.redirect(toPanelFromX({ error: "X_NOT_CONFIGURED" }), 302);
        const target = await deps.brokers.findBySlug(broker);
        // Un corredor solo conecta la suya; la de otro responde como una que no existe (ADR-0022).
        if (target === null || !can(requireAuth(c).user, "x.connect", target.id)) {
          return c.redirect(toPanelFromX({ error: "BROKER_NOT_FOUND" }), 302);
        }
        const state = deps.oauthState.sign(
          { platform: OAUTH_STATE_PLATFORMS.x, broker },
          { ttlSeconds: OAUTH_STATE_TTL_SECONDS },
        );
        const nonce = verifyOAuthStateData(deps.oauthState, state, {
          platform: OAUTH_STATE_PLATFORMS.x,
        })?.nonce;
        if (nonce === undefined) return c.redirect(toPanelFromX({ error: "INTERNAL_ERROR" }), 302);
        const { verifier, challenge } = deps.x.pkce();
        // El verificador va **solo** en la cookie firmada (`HttpOnly`), amarrado a este `state`.
        const sealed = deps.oauthState.sign(
          { platform: X_PKCE_COOKIE_PLATFORM, broker, stateNonce: nonce, verifier },
          { ttlSeconds: OAUTH_STATE_TTL_SECONDS },
        );
        setCookie(c, xCookieName, sealed, { ...xCookieOptions, maxAge: OAUTH_STATE_TTL_SECONDS });
        return c.redirect(deps.x.auth.authorizeUrl(state, challenge), 302);
      })
      .get("/x/callback", async (c) => {
        const cookie = getCookie(c, xCookieName);
        // Un `state` sirve una sola vez: la cookie se borra pase lo que pase.
        deleteCookie(c, xCookieName, xCookieOptions);
        const { code, state, error } = c.req.query();
        if (error !== undefined) return c.redirect(toPanelFromX({ error: "OAUTH_DENIED" }), 302);
        // Sin llamar a X: un `state` ajeno, vencido, de otra plataforma, ya usado, sin su cookie o con
        // la cookie de otro `state` no canjea nada.
        const taken = await takeXState(state, cookie);
        if (taken === null) return c.redirect(toPanelFromX({ error: "OAUTH_STATE_INVALID" }), 302);
        if (code === undefined || code === "") {
          return c.redirect(toPanelFromX({ error: "OAUTH_CODE_MISSING" }), 302);
        }
        if (!deps.x.configured) return c.redirect(toPanelFromX({ error: "X_NOT_CONFIGURED" }), 302);
        try {
          await connectXAccount(
            {
              brokers: deps.brokers,
              platformAccounts: deps.platformAccounts,
              x: deps.x.auth,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            },
            { broker: taken.broker, code, codeVerifier: taken.verifier, signal: c.req.raw.signal },
          );
          return c.redirect(toPanelFromX({ conectada: "x" }), 302);
        } catch (caught) {
          const fields = failureFields(caught);
          deps.logger.warn(fields, "no se pudo conectar la cuenta de X");
          const missing = xMissingScopes(caught);
          return c.redirect(
            toPanelFromX(
              missing === "" ? { error: fields.code } : { error: fields.code, faltan: missing },
            ),
            302,
          );
        }
      })
      // TikTok (F9-T26): Login Kit. El inicio pide sesión y `tiktok.connect`; la vuelta la protege el
      // `state` firmado de un solo uso igual a su cookie `Lax`.
      .get("/tiktok/start", validated("query", oauthStartQuerySchema), async (c) => {
        const { broker } = c.req.valid("query");
        const tiktok = deps.tiktok;
        if (!tiktok.configured) {
          return c.redirect(toPanelFromTikTok({ error: "TIKTOK_NOT_CONFIGURED" }), 302);
        }
        const target = await deps.brokers.findBySlug(broker);
        // Un corredor solo conecta el suyo; el de otro responde como uno que no existe (ADR-0022).
        if (target === null || !can(requireAuth(c).user, "tiktok.connect", target.id)) {
          return c.redirect(toPanelFromTikTok({ error: "BROKER_NOT_FOUND" }), 302);
        }
        // Con la plataforma: un `state` de Instagram o de Mercado Libre no sirve en esta vuelta.
        const state = deps.oauthState.sign(
          { platform: OAUTH_STATE_PLATFORMS.tiktok, broker },
          { ttlSeconds: OAUTH_STATE_TTL_SECONDS },
        );
        setCookie(c, ttCookieName, state, { ...ttCookieOptions, maxAge: OAUTH_STATE_TTL_SECONDS });
        return c.redirect(tiktok.auth.authorizeUrl(state), 302);
      })
      .get("/tiktok/callback", async (c) => {
        const cookie = getCookie(c, ttCookieName);
        // Un `state` sirve una sola vez: la cookie se borra pase lo que pase.
        deleteCookie(c, ttCookieName, ttCookieOptions);
        const { code, state, error } = c.req.query();
        // El operador rechazó en TikTok: solo un aviso para el panel.
        if (error !== undefined)
          return c.redirect(toPanelFromTikTok({ error: "OAUTH_DENIED" }), 302);

        // Sin llamar a TikTok: un `state` ajeno (también el de otra red), vencido, ya usado o sin su
        // cookie no canjea nada.
        const verified = await takeState(state, cookie, OAUTH_STATE_PLATFORMS.tiktok);
        if (verified === null) {
          return c.redirect(toPanelFromTikTok({ error: "OAUTH_STATE_INVALID" }), 302);
        }
        if (code === undefined || code === "") {
          return c.redirect(toPanelFromTikTok({ error: "OAUTH_CODE_MISSING" }), 302);
        }
        const tiktok = deps.tiktok;
        // Sin el par de la app, el canje mandaría un secret vacío: ni se intenta.
        if (!tiktok.configured) {
          return c.redirect(toPanelFromTikTok({ error: "TIKTOK_NOT_CONFIGURED" }), 302);
        }

        try {
          await connectTikTokAccount(
            {
              brokers: deps.brokers,
              platformAccounts: deps.platformAccounts,
              tiktok: tiktok.auth,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            },
            { broker: verified.broker, code, signal: c.req.raw.signal },
          );
          return c.redirect(toPanelFromTikTok({ conectada: "tiktok" }), 302);
        } catch (caught) {
          const fields = failureFields(caught);
          deps.logger.warn(fields, "no se pudo conectar la cuenta de TikTok");
          return c.redirect(toPanelFromTikTok({ error: fields.code }), 302);
        }
      })
      // YouTube (F9.8): el OAuth de Google, solo en las marcas propias del operador.
      .get("/youtube/start", validated("query", oauthStartQuerySchema), async (c) => {
        const { broker } = c.req.valid("query");
        const youtube = deps.youtube;
        const { user } = requireAuth(c);
        const target = await deps.brokers.findBySlug(broker);
        // El de otro corredor responde como uno que no existe (ADR-0022).
        if (target === null || (user.role !== "admin" && user.brokerId !== target.id)) {
          return c.redirect(toPanelFromYouTube({ error: "BROKER_NOT_FOUND" }), 302);
        }
        // Solo el administrador y solo en una marca propia (ADR-0045 punto 1): 403.
        if (!can(user, "youtube.connect", target.id)) {
          throw new AppError("FORBIDDEN", "YouTube lo conecta el administrador");
        }
        assertYouTubeAllowed(target);
        if (!youtube.configured) {
          return c.redirect(toPanelFromYouTube({ error: "YOUTUBE_NOT_CONFIGURED" }), 302);
        }
        const state = deps.oauthState.sign(
          { platform: OAUTH_STATE_PLATFORMS.youtube, broker },
          { ttlSeconds: OAUTH_STATE_TTL_SECONDS },
        );
        setCookie(c, ytCookieName, state, { ...ytCookieOptions, maxAge: OAUTH_STATE_TTL_SECONDS });
        return c.redirect(youtube.auth.authorizeUrl(state), 302);
      })
      .get("/youtube/callback", async (c) => {
        const cookie = getCookie(c, ytCookieName);
        // Un `state` sirve una sola vez: la cookie se borra pase lo que pase.
        deleteCookie(c, ytCookieName, ytCookieOptions);
        const { code, state, error } = c.req.query();
        // El operador rechazó en Google: solo un aviso para el panel.
        if (error !== undefined) {
          return c.redirect(toPanelFromYouTube({ error: "OAUTH_DENIED" }), 302);
        }
        // Sin llamar a Google: un `state` ajeno (también el de otra red), vencido, ya usado o sin su
        // cookie no canjea nada.
        const verified = await takeState(state, cookie, OAUTH_STATE_PLATFORMS.youtube);
        if (verified === null) {
          return c.redirect(toPanelFromYouTube({ error: "OAUTH_STATE_INVALID" }), 302);
        }
        if (code === undefined || code === "") {
          return c.redirect(toPanelFromYouTube({ error: "OAUTH_CODE_MISSING" }), 302);
        }
        const youtube = deps.youtube;
        if (!youtube.configured) {
          return c.redirect(toPanelFromYouTube({ error: "YOUTUBE_NOT_CONFIGURED" }), 302);
        }
        try {
          await connectYouTubeAccount(
            {
              brokers: deps.brokers,
              platformAccounts: deps.platformAccounts,
              youtube: youtube.auth,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            },
            { broker: verified.broker, code, signal: c.req.raw.signal },
          );
          return c.redirect(toPanelFromYouTube({ conectada: "youtube" }), 302);
        } catch (caught) {
          const fields = failureFields(caught);
          deps.logger.warn(fields, "no se pudo conectar el canal de YouTube");
          return c.redirect(toPanelFromYouTube({ error: fields.code }), 302);
        }
      })
  );
}
