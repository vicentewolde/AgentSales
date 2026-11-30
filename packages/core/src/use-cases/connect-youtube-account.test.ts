import { describe, expect, it } from "vitest";
import { AppError } from "../errors.js";
import type { PlatformTokenRefresher } from "../ports/token-refresher.js";
import type { YouTubeAuth } from "../ports/youtube-auth.js";
import {
  contentBrokerFixture,
  createInMemoryBrokerRepository,
  createInMemoryPlatformAccountRepository,
  createInMemoryPublicationRepository,
} from "../testing/index.js";
import { YOUTUBE_SCOPE, youtubeAccountMetaSchema, youtubePrivacyOf } from "../youtube/account.js";
import { connectYouTubeAccount, setYouTubePrivacy } from "./connect-youtube-account.js";
import { disconnectAccount } from "./disconnect-account.js";
import { ensureRotatingAccessToken } from "./ensure-access-token.js";

// F9.8-T02: conectar el canal de YouTube de una marca propia con el código de Google (sin red).

const NOW = new Date("2026-11-30T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const CODE = "codigo-de-prueba-google";
const ACCESS = "ya29.acceso-de-prueba";
const REFRESH = "1//refresco-de-prueba";
const CHANNEL = "UC0123456789abcdefghijkl";

type FakeOptions = { scopes?: string[]; refreshTokenExpiresAt?: Date | null; error?: AppError };

function fakeYouTube(options: FakeOptions = {}) {
  const calls: string[] = [];
  const youtube: Pick<YouTubeAuth, "exchangeCode" | "channel"> = {
    async exchangeCode(code) {
      calls.push(`exchange:${code}`);
      return {
        accessToken: ACCESS,
        refreshToken: REFRESH,
        scopes: options.scopes ?? [YOUTUBE_SCOPE],
        accessTokenExpiresAt: new Date(NOW.getTime() + HOUR),
        refreshTokenExpiresAt: options.refreshTokenExpiresAt ?? null,
      };
    },
    async channel(accessToken) {
      calls.push(`channel:${accessToken}`);
      if (options.error) throw options.error;
      return { id: CHANNEL, title: "AgentPey" };
    },
  };
  return { youtube, calls };
}

function setup(options: FakeOptions & { own?: boolean } = {}) {
  const broker = contentBrokerFixture({ kind: "brand", operatorOwned: options.own ?? true });
  const brokers = createInMemoryBrokerRepository([broker]);
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const { youtube, calls } = fakeYouTube(options);
  return {
    broker,
    platformAccounts,
    calls,
    deps: { brokers, platformAccounts, youtube, now: () => NOW },
  };
}

describe("connectYouTubeAccount (F9.8-T02)", () => {
  it("conecta el canal: el par cifrado, la meta con la privacidad no listada", async () => {
    const { broker, platformAccounts, calls, deps } = setup();

    const account = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });

    expect(calls).toEqual([`exchange:${CODE}`, `channel:${ACCESS}`]);
    expect(account).toMatchObject({
      brokerId: broker.id,
      platform: "youtube",
      externalAccountId: CHANNEL,
      displayName: "AgentPey",
      status: "connected",
      tokenExpiresAt: null,
    });
    expect(youtubeAccountMetaSchema.parse(account.meta)).toEqual({
      channelTitle: "AgentPey",
      privacy: "unlisted",
      scopes: [YOUTUBE_SCOPE],
      connectedAt: NOW.toISOString(),
      tokenRefreshedAt: null,
      accessTokenExpiresAt: new Date(NOW.getTime() + HOUR).toISOString(),
    });
    expect(await platformAccounts.getCredentials(account.id)).toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
    });
  });

  it("guarda el vencimiento del refresh token si Google lo informa (modo Testing)", async () => {
    const expires = new Date(NOW.getTime() + 7 * 24 * HOUR);
    const { broker, deps } = setup({ refreshTokenExpiresAt: expires });
    const account = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    expect(account.tokenExpiresAt).toEqual(expires);
  });

  it("un corredor que no es propio: FORBIDDEN, sin llamar a Google", async () => {
    const { broker, calls, deps } = setup({ own: false });
    await expect(
      connectYouTubeAccount(deps, { broker: broker.slug, code: CODE }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  it("sin el permiso de YouTube: YOUTUBE_PERMISSION_DENIED, sin leer el canal", async () => {
    const { broker, calls, deps } = setup({ scopes: ["openid"] });
    await expect(
      connectYouTubeAccount(deps, { broker: broker.slug, code: CODE }),
    ).rejects.toMatchObject({ code: "YOUTUBE_PERMISSION_DENIED" });
    expect(calls).toEqual([`exchange:${CODE}`]);
  });

  it("la cuenta sin canal: el error de Google pasa tal cual y no guarda nada", async () => {
    const { broker, platformAccounts, deps } = setup({
      error: new AppError("YOUTUBE_NO_CHANNEL", "sin canal"),
    });
    await expect(
      connectYouTubeAccount(deps, { broker: broker.slug, code: CODE }),
    ).rejects.toMatchObject({ code: "YOUTUBE_NO_CHANNEL" });
    expect(await platformAccounts.listByBroker(broker.id)).toEqual([]);
  });

  it("reconectar el mismo canal conserva la privacidad elegida", async () => {
    const { broker, platformAccounts, deps } = setup();
    const first = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    await setYouTubePrivacy({ platformAccounts }, { accountId: first.id, privacy: "public" });
    const again = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    expect(again.id).toBe(first.id);
    expect(youtubePrivacyOf(again.meta)).toBe("public");
  });
});

describe("setYouTubePrivacy (F9.8-T02)", () => {
  it("cambia la privacidad y dice si cambió", async () => {
    const { broker, platformAccounts, deps } = setup();
    const account = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    const changed = await setYouTubePrivacy(
      { platformAccounts },
      { accountId: account.id, privacy: "private" },
    );
    expect(changed.changed).toBe(true);
    expect(changed.account.meta.privacy).toBe("private");
    const same = await setYouTubePrivacy(
      { platformAccounts },
      { accountId: account.id, privacy: "private" },
    );
    expect(same.changed).toBe(false);
  });

  it("otra red: ACCOUNT_PRIVACY_NOT_SUPPORTED; una que no existe: ACCOUNT_NOT_FOUND", async () => {
    const { broker, platformAccounts } = setup();
    const other = await platformAccounts.upsertConnected({
      brokerId: broker.id,
      platform: "linkedin",
      externalAccountId: "urn:li:person:1",
      displayName: "Perfil",
      tokenExpiresAt: null,
      meta: {},
      credentials: { accessToken: "token" },
    });
    await expect(
      setYouTubePrivacy({ platformAccounts }, { accountId: other.id, privacy: "public" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_PRIVACY_NOT_SUPPORTED" });
    await expect(
      setYouTubePrivacy({ platformAccounts }, { accountId: "nada", privacy: "public" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});

describe("disconnectAccount de YouTube (F9.8-T02): revoca en Google", () => {
  async function connected(revoke: (token: string) => Promise<void>) {
    const { broker, platformAccounts, deps } = setup();
    const account = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    const disconnectDeps = {
      platformAccounts,
      publications: createInMemoryPublicationRepository(),
      queue: { enqueue: async () => "job" },
      marketplaceAutomation: false,
      revokers: { youtube: { revoke } },
    };
    return { account, platformAccounts, disconnectDeps };
  }

  it("revoca el refresh token antes de borrar las credenciales", async () => {
    const revoked: string[] = [];
    const { account, platformAccounts, disconnectDeps } = await connected(async (token) => {
      revoked.push(token);
    });
    const result = await disconnectAccount(disconnectDeps, { accountId: account.id });
    expect(revoked).toEqual([REFRESH]);
    expect(result).toMatchObject({ status: "revoked", hasCredentials: false });
    expect(platformAccounts.storedCredentials(account.id)).toBeNull();
    // Repetirlo no vuelve a llamar a Google: ya no hay credenciales.
    await disconnectAccount(disconnectDeps, { accountId: account.id });
    expect(revoked).toEqual([REFRESH]);
  });

  it("si Google no responde, la cuenta sigue conectada y el error sube", async () => {
    const { account, platformAccounts, disconnectDeps } = await connected(async () => {
      throw new AppError("YOUTUBE_UNREACHABLE", "sin red", { retriable: true });
    });
    await expect(
      disconnectAccount(disconnectDeps, { accountId: account.id }),
    ).rejects.toMatchObject({ code: "YOUTUBE_UNREACHABLE" });
    expect(await platformAccounts.get(account.id)).toMatchObject({ status: "connected" });
  });
});

describe("renovar el token de YouTube en Testing (F9.8)", () => {
  it("si Google no informa el vencimiento del refresh token al renovar, se conserva el de la conexión", async () => {
    const testingExpiry = new Date(NOW.getTime() + 7 * 24 * HOUR);
    const { broker, platformAccounts, deps } = setup({ refreshTokenExpiresAt: testingExpiry });
    const account = await connectYouTubeAccount(deps, { broker: broker.slug, code: CODE });
    expect(account.tokenExpiresAt).toEqual(testingExpiry);
    const later = new Date(NOW.getTime() + 2 * HOUR);
    const youtube: PlatformTokenRefresher = {
      async refresh(refreshToken) {
        return {
          accessToken: "ya29.renovado",
          refreshToken,
          accessTokenExpiresAt: new Date(later.getTime() + HOUR),
          refreshTokenExpiresAt: null,
        };
      },
      isRejected: () => false,
    };

    await expect(
      ensureRotatingAccessToken(
        { platformAccounts, refreshers: { youtube }, now: () => later },
        account.id,
      ),
    ).resolves.toBe("ya29.renovado");

    expect(await platformAccounts.get(account.id)).toMatchObject({
      tokenExpiresAt: testingExpiry,
      meta: { tokenRefreshedAt: later.toISOString(), privacy: "unlisted" },
    });
  });
});
