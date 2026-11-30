import type { InstagramAuth, PlatformTokenRefresher } from "@agentsales/core";
import { createInMemoryPlatformAccountRepository } from "@agentsales/core/testing";
import { describe, expect, it } from "vitest";
import { captureLogger } from "../../test/content-fixture.js";
import { registerJobs, type WorkerBoss } from "./registry.js";
import { TOKENS_REFRESH_QUEUE, tokensRefreshJob } from "./tokens-refresh.js";

// F9.8-T02: YouTube entra al job `tokens.refresh` con la renovación de Google (la misma del
// intento); Google no rota el refresh token y el cliente devuelve el mismo.

const NOW = new Date("2026-10-20T12:00:00Z");

async function setup(tokenRefreshers?: { youtube: PlatformTokenRefresher }) {
  const platformAccounts = createInMemoryPlatformAccountRepository();
  const account = await platformAccounts.upsertConnected({
    brokerId: "marca-1",
    platform: "youtube",
    externalAccountId: "UC123",
    displayName: "AgentPey",
    tokenExpiresAt: null,
    meta: {
      channelTitle: "AgentPey",
      privacy: "unlisted",
      accessTokenExpiresAt: NOW.toISOString(),
    },
    credentials: { accessToken: "ya29.viejo", refreshToken: "1//viejo" },
  });
  let work: Parameters<WorkerBoss["work"]>[2] | undefined;
  const boss: WorkerBoss = {
    createQueue: async () => {},
    updateQueue: async () => {},
    getQueue: async () => ({ policy: "exclusive" }),
    work: async (_name, _options, handler) => {
      work = handler;
      return "w1";
    },
    schedule: async () => {},
  };
  const unusedInstagram: Pick<InstagramAuth, "refresh"> = {
    refresh: async () => {
      throw new Error("Instagram no debía llamarse");
    },
  };
  const { logger, lines } = captureLogger();
  await registerJobs(
    boss,
    [
      tokensRefreshJob({
        platformAccounts,
        instagram: unusedInstagram,
        mercadoLibre: null,
        ...(tokenRefreshers === undefined ? {} : { refreshers: tokenRefreshers }),
        signal: new AbortController().signal,
        now: () => NOW,
      }),
    ],
    logger,
  );
  const run = () =>
    work?.([{ id: "job-1", data: {}, retryCount: 0, retryLimit: TOKENS_REFRESH_QUEUE.retryLimit }]);
  return { platformAccounts, account, run, lines };
}

describe("tokens.refresh con YouTube (F9.8-T02)", () => {
  it("renueva el acceso, conserva el refresh token y no registra tokens", async () => {
    const calls: string[] = [];
    const youtube: PlatformTokenRefresher = {
      async refresh(refreshToken) {
        calls.push(refreshToken);
        return {
          accessToken: "ya29.nuevo",
          refreshToken,
          accessTokenExpiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
          refreshTokenExpiresAt: null,
        };
      },
      isRejected: () => false,
    };
    const { platformAccounts, account, run, lines } = await setup({ youtube });

    await run();

    expect(calls).toEqual(["1//viejo"]);
    expect(platformAccounts.storedCredentials(account.id)).toEqual({
      accessToken: "ya29.nuevo",
      refreshToken: "1//viejo",
    });
    expect(JSON.stringify(lines)).not.toMatch(/ya29\.|1\/\//);
  });

  it("sin la app de Google, la cuenta queda sin cambiar y el aviso lo dice", async () => {
    const { platformAccounts, account, run, lines } = await setup();

    await run();

    expect(platformAccounts.storedCredentials(account.id)).toEqual({
      accessToken: "ya29.viejo",
      refreshToken: "1//viejo",
    });
    expect(JSON.stringify(lines)).toContain("TOKEN_REFRESH_NOT_CONFIGURED");
  });
});
