import { AppError, type YouTubeAuth } from "@agentsales/core";
import { describe, expect, it } from "vitest";
import { brokerData, harness } from "../../test/harness.js";
import { type AccountsDeps, runConnect, runYouTubePrivacy } from "./accounts.js";

// F9.8-T02: `accounts connect youtube --broker <slug>` abre el inicio del OAuth de Google que da la
// API, y `accounts youtube-privacy <id> public|unlisted|private` (pregunta antes de public).

const unused = () => new AppError("YOUTUBE_AUTH_INVALID", "no se usa aquí");
const unusedYouTube: YouTubeAuth = {
  authorizeUrl: (state) => `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
  exchangeCode: async () => {
    throw unused();
  },
  channel: async () => {
    throw unused();
  },
  revoke: async () => {
    throw unused();
  },
  refresh: async () => {
    throw unused();
  },
  isRejected: () => false,
};

async function setup(options: { configured?: boolean; confirm?: boolean } = {}) {
  const opened: string[] = [];
  const h = harness({
    deps: {
      youtube: {
        auth: unusedYouTube,
        configured: options.configured ?? true,
        secureCookie: true,
        // Distinto del que escribiría alguien a mano: el enlace tiene que venir de la API.
        startUrl: "https://agentsales.test/api/oauth/youtube/start",
      },
    },
  });
  const brand = await h.brokers.create(brokerData("marca"), { kind: "brand" });
  const deps: AccountsDeps = {
    ...h.io,
    client: h.client,
    stdinIsTty: () => true,
    readStdin: async () => "",
    openUrl: (url) => opened.push(url),
    now: () => new Date("2026-11-30T12:00:00Z"),
    confirm: async () => options.confirm ?? false,
    sleep: async () => {},
    clock: () => 0,
  };
  return { h, deps, opened, brand };
}

describe("accounts connect youtube (F9.8-T02)", () => {
  it("imprime y abre el inicio del OAuth que da la API, con el corredor", async () => {
    const { h, deps, opened } = await setup();

    expect(await runConnect(deps, "YouTube", { broker: "Marca" })).toBe(0);

    expect(opened).toEqual(["https://agentsales.test/api/oauth/youtube/start?broker=marca"]);
    expect(h.text()).toContain(opened[0]);
    expect(h.text()).toContain("youtube-privacy");
  });

  it("sin la app de Google en la API: YOUTUBE_NOT_CONFIGURED, sin abrir nada", async () => {
    const { h, deps, opened } = await setup({ configured: false });
    expect(await runConnect(deps, "youtube", { broker: "marca" })).toBe(1);
    expect(h.errors()).toContain("YOUTUBE_NOT_CONFIGURED");
    expect(opened).toEqual([]);
  });

  it("una opción de otro canal no se ignora", async () => {
    const { h, deps, opened } = await setup();
    expect(await runConnect(deps, "youtube", { broker: "marca", webhookStdin: true })).toBe(1);
    expect(h.errors()).toContain("OPTION_NOT_FOR_PLATFORM");
    expect(opened).toEqual([]);
  });
});

describe("accounts youtube-privacy (F9.8-T02)", () => {
  async function withAccount(options: { confirm?: boolean } = {}) {
    const s = await setup(options);
    const account = await s.h.platformAccounts.upsertConnected({
      brokerId: s.brand.id,
      platform: "youtube",
      externalAccountId: "UC123",
      displayName: "AgentPey",
      tokenExpiresAt: null,
      meta: { channelTitle: "AgentPey", privacy: "unlisted" },
      credentials: { accessToken: "ya29.x", refreshToken: "1//x" },
    });
    return { ...s, account };
  }

  it("public pregunta antes; sin confirmar no cambia nada", async () => {
    const { h, deps, account } = await withAccount();
    expect(await runYouTubePrivacy(deps, account.id, "public")).toBe(1);
    expect(h.errors()).toContain("No se cambió la privacidad");
    expect((await h.platformAccounts.get(account.id))?.meta.privacy).toBe("unlisted");
  });

  it("con --yes (o confirmando) pasa a public; private no pregunta; repetir no cambia", async () => {
    const { h, deps, account } = await withAccount();
    expect(await runYouTubePrivacy(deps, account.id, "public", { yes: true })).toBe(0);
    expect(h.text()).toContain("✓ Los videos de AgentPey (YouTube) suben públicos");
    expect((await h.platformAccounts.get(account.id))?.meta.privacy).toBe("public");
    expect(await runYouTubePrivacy(deps, account.id, "private")).toBe(0);
    expect(await runYouTubePrivacy(deps, account.id, "PRIVATE")).toBe(0);
    expect(h.text()).toContain("Sin cambios");
  });

  it("una privacidad o un id que no sirven no llaman a la API", async () => {
    const { h, deps, account } = await withAccount();
    expect(await runYouTubePrivacy(deps, account.id, "todos")).toBe(1);
    expect(h.errors()).toContain("PRIVACY_INVALID");
    expect(await runYouTubePrivacy(deps, "no-es-un-id", "public")).toBe(1);
    expect(h.errors()).toContain("ACCOUNT_ID_INVALID");
    expect(h.requests).toEqual([]);
  });
});
