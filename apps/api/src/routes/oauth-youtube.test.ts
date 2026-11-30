import { randomUUID } from "node:crypto";
import { createStateSigner } from "@agentsales/config";
import { ALL_SCOPE, AppError, YOUTUBE_SCOPE, type YouTubeAuth } from "@agentsales/core";
import {
  contentBrokerFixture,
  createInMemoryBrokerRepository,
  createInMemoryPlatformAccountRepository,
} from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  fakeInstagramAuth,
  TEST_ENCRYPTION_KEY,
  testAuth,
  testDeps,
  withAdminSession,
} from "../testing/index.js";
import { tiktokStateCookieName, youtubeStateCookieName } from "./oauth.js";

// F9.8-T02: el OAuth de Google para YouTube en la API (ADR-0045): solo el administrador y solo en
// una marca propia (si no, 403); el `state` firmado de un solo uso en su cookie; la privacidad, y
// revocar en Google al desconectar. Google es un doble: nada sale a la red.

const API = "http://localhost:8787";
const PANEL = "http://localhost:5173";
const NOW = new Date("2026-11-30T12:00:00Z");
const BROKER_TOKEN = "token-de-un-corredor";

/** Google falso: canjea el código (`malo…` es invalid_grant; `sin-canal…`, sin canal). */
function fakeYouTubeAuth(): YouTubeAuth & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    authorizeUrl: (state) =>
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=cliente&state=${encodeURIComponent(state)}`,
    async exchangeCode(code) {
      calls.push("exchange");
      if (code.startsWith("malo")) {
        throw new AppError("YOUTUBE_AUTH_INVALID", "Google no aceptó el código", {
          details: { oauthError: "invalid_grant" },
        });
      }
      return {
        accessToken: `ya29.${code}`,
        refreshToken: `1//${code}`,
        scopes: [YOUTUBE_SCOPE],
        accessTokenExpiresAt: new Date(NOW.getTime() + 3_600_000),
        refreshTokenExpiresAt: null,
      };
    },
    async channel(accessToken) {
      calls.push("channel");
      if (accessToken.includes("sin-canal")) {
        throw new AppError("YOUTUBE_NO_CHANNEL", "Esa cuenta de Google no tiene canal");
      }
      return { id: "UC123", title: "AgentPey" };
    },
    async revoke(token) {
      calls.push(`revoke:${token}`);
    },
    async refresh(refreshToken) {
      calls.push(`refresh:${refreshToken}`);
      return {
        accessToken: "ya29.renovado",
        refreshToken,
        accessTokenExpiresAt: new Date(NOW.getTime() + 3_600_000),
        refreshTokenExpiresAt: null,
      };
    },
    isRejected: () => false,
  };
}

function setup(options: { configured?: boolean; own?: boolean } = {}) {
  const broker = contentBrokerFixture({ kind: "brand", operatorOwned: options.own ?? true });
  const brokers = createInMemoryBrokerRepository([broker]);
  const platformAccounts = createInMemoryPlatformAccountRepository({ nextId: randomUUID });
  const youtube = fakeYouTubeAuth();
  const auth = testAuth();
  const deps = testDeps({
    brokers,
    platformAccounts,
    access: { allowedHosts: ["localhost:8787"], allowedOrigins: [PANEL] },
    panelUrl: PANEL,
    instagram: { auth: fakeInstagramAuth(), oauthConfigured: true, secureCookie: false },
    youtube: {
      auth: youtube,
      configured: options.configured ?? true,
      secureCookie: false,
      startUrl: `${API}/api/oauth/youtube/start`,
    },
    now: () => NOW,
  });
  deps.auth = { ...auth, brokers };
  // Un usuario del mismo corredor (no administrador): nunca conecta YouTube.
  const user = auth.repos.seed.user({
    email: "marca@ejemplo.cl",
    name: "Marca",
    role: "broker",
    brokerId: broker.id,
  });
  auth.repos.seed.session({
    userId: user.id,
    tokenHash: auth.tokens.hash(BROKER_TOKEN),
    client: "panel",
  });
  const app = withAdminSession(createApp(deps));
  const cookieName = youtubeStateCookieName(false);
  const start = async (slug = broker.slug, headers: Record<string, string> = {}) => {
    const response = await app.request(`${API}/oauth/youtube/start?broker=${slug}`, { headers });
    const cookie = response.headers.get("set-cookie") ?? "";
    const state = new RegExp(`${cookieName}=([^;]+)`).exec(cookie)?.[1] ?? "";
    return { response, cookie, state: decodeURIComponent(state) };
  };
  const callback = (query: Record<string, string>, cookieState?: string, name = cookieName) =>
    app.request(`${API}/oauth/youtube/callback?${new URLSearchParams(query)}`, {
      headers:
        cookieState === undefined ? {} : { Cookie: `${name}=${encodeURIComponent(cookieState)}` },
    });
  return { app, broker, platformAccounts, youtube, start, callback, cookieName };
}

const panelRedirect = (response: Response) => {
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe(`${PANEL}/cuentas`);
  return Object.fromEntries(location.searchParams);
};

describe("GET /oauth/youtube/start (F9.8-T02)", () => {
  it("firma el state con la plataforma y el corredor, lo deja en su cookie y manda a Google", async () => {
    const { start, youtube } = setup();
    const { response, cookie, state } = await start();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(youtube.authorizeUrl(state));
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(createStateSigner(TEST_ENCRYPTION_KEY).verify(state)).toMatchObject({
      platform: "youtube",
    });
  });

  it("un corredor que no es marca propia: 403, sin state ni Google", async () => {
    const t = setup({ own: false });
    const { response, cookie } = await t.start();
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    expect(cookie).toBe("");
    expect(t.youtube.calls).toEqual([]);
  });

  it("un usuario de corredor (aunque sea de su marca): 403", async () => {
    const t = setup();
    const { response } = await t.start(t.broker.slug, { authorization: `Bearer ${BROKER_TOKEN}` });
    expect(response.status).toBe(403);
  });

  it("sin el par de la app: vuelve al panel con YOUTUBE_NOT_CONFIGURED; un corredor que no existe, BROKER_NOT_FOUND", async () => {
    const t = setup({ configured: false });
    expect(panelRedirect((await t.start()).response)).toEqual({
      error: "YOUTUBE_NOT_CONFIGURED",
      proveedor: "youtube",
    });
    expect(panelRedirect((await t.start("no-existe")).response)).toEqual({
      error: "BROKER_NOT_FOUND",
      proveedor: "youtube",
    });
  });
});

describe("GET /oauth/youtube/callback (F9.8-T02)", () => {
  it("con el state y su cookie canjea, lee el canal, guarda el par cifrado y vuelve al panel", async () => {
    const t = setup();
    const { state } = await t.start();

    const response = await t.callback({ code: "codigo-1", state, scope: YOUTUBE_SCOPE }, state);

    expect(panelRedirect(response)).toEqual({ conectada: "youtube", proveedor: "youtube" });
    expect(t.youtube.calls).toEqual(["exchange", "channel"]);
    const [account] = await t.platformAccounts.list(ALL_SCOPE);
    expect(account).toMatchObject({
      platform: "youtube",
      externalAccountId: "UC123",
      displayName: "AgentPey",
      status: "connected",
      meta: { channelTitle: "AgentPey", privacy: "unlisted" },
    });
    expect(t.platformAccounts.storedCredentials(account?.id ?? "")).toEqual({
      accessToken: "ya29.codigo-1",
      refreshToken: "1//codigo-1",
    });
    expect(response.headers.get("set-cookie")).toContain(`${t.cookieName}=;`);
    expect(response.headers.get("location")).not.toMatch(/codigo-1|ya29\.|1\/\//);
  });

  it("el state es de un solo uso: la misma vuelta otra vez (aun con su cookie) no canjea", async () => {
    const t = setup();
    const { state } = await t.start();
    await t.callback({ code: "codigo-1", state }, state);

    const again = await t.callback({ code: "codigo-1", state }, state);

    expect(panelRedirect(again)).toEqual({ error: "OAUTH_STATE_INVALID", proveedor: "youtube" });
    expect(t.youtube.calls).toEqual(["exchange", "channel"]);
  });

  it("sin cookie, con otra cookie o con el state de otra red no llama a Google", async () => {
    const t = setup();
    const { state } = await t.start();
    const tiktokState = createStateSigner(TEST_ENCRYPTION_KEY).sign(
      { platform: "tiktok", broker: t.broker.slug },
      { ttlSeconds: 600 },
    );
    for (const response of [
      await t.callback({ code: "c", state }),
      await t.callback({ code: "c", state }, "otro-state"),
      await t.callback({ code: "c", state: tiktokState }, tiktokState),
      await t.callback(
        { code: "c", state: tiktokState },
        tiktokState,
        tiktokStateCookieName(false),
      ),
    ]) {
      expect(panelRedirect(response)).toEqual({
        error: "OAUTH_STATE_INVALID",
        proveedor: "youtube",
      });
    }
    expect(t.youtube.calls).toEqual([]);
  });

  it("si el operador rechaza en Google: OAUTH_DENIED, sin canjear", async () => {
    const t = setup();
    const { state } = await t.start();
    const response = await t.callback({ error: "access_denied", state }, state);
    expect(panelRedirect(response)).toEqual({ error: "OAUTH_DENIED", proveedor: "youtube" });
    expect(t.youtube.calls).toEqual([]);
  });

  it("una cuenta sin canal o un código vencido vuelven con su código y no guardan nada", async () => {
    const t = setup();
    const first = await t.start();
    const noChannel = await t.callback({ code: "sin-canal", state: first.state }, first.state);
    expect(panelRedirect(noChannel)).toEqual({
      error: "YOUTUBE_NO_CHANNEL",
      proveedor: "youtube",
    });
    const second = await t.start();
    const expired = await t.callback({ code: "malo", state: second.state }, second.state);
    expect(panelRedirect(expired)).toEqual({ error: "YOUTUBE_AUTH_INVALID", proveedor: "youtube" });
    await expect(t.platformAccounts.list(ALL_SCOPE)).resolves.toEqual([]);
  });
});

describe("/accounts con YouTube (F9.8-T02)", () => {
  async function connected(t: ReturnType<typeof setup>) {
    return t.platformAccounts.upsertConnected({
      brokerId: t.broker.id,
      platform: "youtube",
      externalAccountId: "UC123",
      displayName: "AgentPey",
      tokenExpiresAt: null,
      meta: {
        channelTitle: "AgentPey",
        privacy: "unlisted",
        scopes: [YOUTUBE_SCOPE],
        connectedAt: NOW.toISOString(),
        tokenRefreshedAt: null,
        accessTokenExpiresAt: NOW.toISOString(),
      },
      credentials: { accessToken: "ya29.viejo", refreshToken: "1//viejo" },
    });
  }
  const post = (t: ReturnType<typeof setup>, path: string, body: unknown) =>
    t.app.request(`${API}/accounts${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: PANEL },
      body: JSON.stringify(body),
    });

  it("la lista dice si YouTube está configurado, dónde empieza y la privacidad de la cuenta", async () => {
    const t = setup();
    await connected(t);
    const response = await t.app.request(`${API}/accounts`);
    const body = (await response.json()) as {
      connect: { youtube?: unknown };
      accounts: Array<{ platform: string; youtubePrivacy?: string; permissions: unknown }>;
    };
    expect(body.connect.youtube).toEqual({
      configured: true,
      startUrl: `${API}/api/oauth/youtube/start`,
      allowed: true,
    });
    expect(body.accounts[0]).toMatchObject({
      platform: "youtube",
      youtubePrivacy: "unlisted",
      permissions: [YOUTUBE_SCOPE],
    });
  });

  it("cambiar la privacidad (administrador); un valor que no existe, 400", async () => {
    const t = setup();
    const account = await connected(t);
    const changed = await post(t, `/${account.id}/youtube-privacy`, { privacy: "public" });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      changed: true,
      account: { youtubePrivacy: "public" },
    });
    const invalid = await post(t, `/${account.id}/youtube-privacy`, { privacy: "todos" });
    expect(invalid.status).toBe(400);
  });

  it("el refresco a pedido renueva con Google y conserva el refresh token", async () => {
    const t = setup();
    const account = await connected(t);
    const response = await post(t, `/${account.id}/refresh`, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "refreshed" });
    expect(t.youtube.calls).toEqual(["refresh:1//viejo"]);
    expect(t.platformAccounts.storedCredentials(account.id)).toEqual({
      accessToken: "ya29.renovado",
      refreshToken: "1//viejo",
    });
  });

  it("desconectar revoca el refresh token en Google y borra las credenciales", async () => {
    const t = setup();
    const account = await connected(t);
    const response = await post(t, `/${account.id}/disconnect`, {});
    expect(response.status).toBe(200);
    expect(t.youtube.calls).toEqual(["revoke:1//viejo"]);
    expect(await t.platformAccounts.get(account.id)).toMatchObject({
      status: "revoked",
      hasCredentials: false,
    });
  });
});
