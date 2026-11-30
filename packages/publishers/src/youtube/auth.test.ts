import { ensureRotatingAccessToken, YOUTUBE_SCOPE } from "@agentsales/core";
import { createInMemoryPlatformAccountRepository } from "@agentsales/core/testing";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { errorText, usePlatformServer } from "../../test/msw-server.js";
import { createYouTubeAuth } from "./auth.js";

// F9.8-T02: el OAuth de Google para YouTube con msw: la URL de autorización, el canje, el canal,
// la renovación y revocar. Nada sale a Google.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
const NOW = new Date("2026-11-30T12:00:00Z");
const SECRET = "secreto-de-la-app-google";
const REDIRECT = "https://agentsales.agentpey.com/api/oauth/youtube/callback";

const { server, recorded } = usePlatformServer();

const auth = () =>
  createYouTubeAuth({
    clientId: "cliente.apps.googleusercontent.com",
    clientSecret: SECRET,
    redirectUri: REDIRECT,
    now: () => NOW,
  });

describe("createYouTubeAuth (F9.8-T02)", () => {
  it("authorizeUrl: offline, consent, include_granted_scopes, el scope force-ssl y el state", () => {
    const url = new URL(auth().authorizeUrl("state-firmado"));
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cliente.apps.googleusercontent.com",
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: YOUTUBE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state: "state-firmado",
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  it("canje con refresh_token: el par, los permisos y los vencimientos", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json({
          access_token: "ya29.acceso",
          refresh_token: "1//refresco",
          expires_in: 3599,
          refresh_token_expires_in: 604799,
          scope: `${YOUTUBE_SCOPE} openid`,
          token_type: "Bearer",
        }),
      ),
    );

    const exchanged = await auth().exchangeCode(" codigo ");

    expect(exchanged).toEqual({
      accessToken: "ya29.acceso",
      refreshToken: "1//refresco",
      scopes: [YOUTUBE_SCOPE, "openid"],
      accessTokenExpiresAt: new Date(NOW.getTime() + 3599 * 1000),
      refreshTokenExpiresAt: new Date(NOW.getTime() + 604799 * 1000),
    });
    const [request] = await recorded();
    expect(Object.fromEntries(request?.form ?? [])).toEqual({
      code: "codigo",
      client_id: "cliente.apps.googleusercontent.com",
      client_secret: SECRET,
      redirect_uri: REDIRECT,
      grant_type: "authorization_code",
    });
    expect(request?.url.search).toBe("");
  });

  it("canje sin refresh_token: YOUTUBE_UNEXPECTED_RESPONSE (no se podría renovar)", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json({ access_token: "ya29.acceso", expires_in: 3599, scope: YOUTUBE_SCOPE }),
      ),
    );
    await expect(auth().exchangeCode("codigo")).rejects.toMatchObject({
      code: "YOUTUBE_UNEXPECTED_RESPONSE",
      details: { reason: "refresh_token_missing" },
    });
  });

  it("canje con un código vencido: YOUTUBE_AUTH_INVALID, sin el secret ni el código", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json(
          { error: "invalid_grant", error_description: "Bad Request" },
          { status: 400 },
        ),
      ),
    );
    const caught = await auth()
      .exchangeCode("codigo-secreto")
      .catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: "YOUTUBE_AUTH_INVALID", retriable: false });
    expect(errorText(caught)).not.toContain(SECRET);
    expect(errorText(caught)).not.toContain("codigo-secreto");
  });

  it("invalid_client: YOUTUBE_APP_CREDENTIALS_INVALID", async () => {
    server.use(
      http.post(TOKEN_URL, () => HttpResponse.json({ error: "invalid_client" }, { status: 401 })),
    );
    await expect(auth().exchangeCode("codigo")).rejects.toMatchObject({
      code: "YOUTUBE_APP_CREDENTIALS_INVALID",
    });
  });

  it("el canal del token", async () => {
    server.use(
      http.get(CHANNELS_URL, () =>
        HttpResponse.json({ items: [{ id: "UC123", snippet: { title: "AgentPey" } }] }),
      ),
    );
    await expect(auth().channel("ya29.acceso")).resolves.toEqual({
      id: "UC123",
      title: "AgentPey",
    });
    const [request] = await recorded();
    expect(request?.url.searchParams.get("part")).toBe("snippet");
    expect(request?.url.searchParams.get("mine")).toBe("true");
    expect(request?.authorization).toBe("Bearer ya29.acceso");
  });

  it.each([
    ["sin items", () => HttpResponse.json({ kind: "youtube#channelListResponse", items: [] })],
    ["sin la lista", () => HttpResponse.json({ kind: "youtube#channelListResponse" })],
    [
      "youtubeSignupRequired",
      () =>
        HttpResponse.json(
          { error: { code: 401, errors: [{ reason: "youtubeSignupRequired" }] } },
          { status: 403 },
        ),
    ],
  ])("cuenta sin canal (%s): YOUTUBE_NO_CHANNEL", async (_name, respond) => {
    server.use(http.get(CHANNELS_URL, respond));
    await expect(auth().channel("ya29.acceso")).rejects.toMatchObject({
      code: "YOUTUBE_NO_CHANNEL",
    });
  });

  it("refresco: Google no rota el refresh token y se conserva el mismo", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json({ access_token: "ya29.nuevo", expires_in: 3599, scope: YOUTUBE_SCOPE }),
      ),
    );
    await expect(auth().refresh("1//refresco")).resolves.toEqual({
      accessToken: "ya29.nuevo",
      refreshToken: "1//refresco",
      accessTokenExpiresAt: new Date(NOW.getTime() + 3599 * 1000),
      refreshTokenExpiresAt: null,
    });
    const [request] = await recorded();
    expect(Object.fromEntries(request?.form ?? [])).toEqual({
      client_id: "cliente.apps.googleusercontent.com",
      client_secret: SECRET,
      refresh_token: "1//refresco",
      grant_type: "refresh_token",
    });
  });

  it("refresco: si llega un refresh token nuevo, se guarda ese", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json({
          access_token: "ya29.nuevo",
          refresh_token: "1//otro",
          expires_in: 3599,
        }),
      ),
    );
    await expect(auth().refresh("1//refresco")).resolves.toMatchObject({
      refreshToken: "1//otro",
    });
  });

  it("refresco con invalid_grant: YOUTUBE_AUTH_EXPIRED, y la cuenta queda vencida", async () => {
    server.use(
      http.post(TOKEN_URL, () =>
        HttpResponse.json(
          { error: "invalid_grant", error_description: "Token has been expired or revoked." },
          { status: 400 },
        ),
      ),
    );
    const youtube = auth();
    const caught = await youtube.refresh("1//refresco").catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: "YOUTUBE_AUTH_EXPIRED", retriable: false });
    expect(youtube.isRejected(caught)).toBe(true);

    const platformAccounts = createInMemoryPlatformAccountRepository();
    const account = await platformAccounts.upsertConnected({
      brokerId: "marca",
      platform: "youtube",
      externalAccountId: "UC123",
      displayName: "AgentPey",
      tokenExpiresAt: null,
      meta: { accessTokenExpiresAt: NOW.toISOString() },
      credentials: { accessToken: "ya29.viejo", refreshToken: "1//refresco" },
    });
    await expect(
      ensureRotatingAccessToken(
        { platformAccounts, refreshers: { youtube }, now: () => NOW },
        account.id,
      ),
    ).rejects.toMatchObject({ code: "TOKEN_REFRESH_REJECTED" });
    expect(await platformAccounts.get(account.id)).toMatchObject({ status: "expired" });
  });

  it("la red o un 5xx al renovar no son un rechazo", async () => {
    server.use(http.post(TOKEN_URL, () => new HttpResponse("caído", { status: 503 })));
    const youtube = auth();
    const caught = await youtube.refresh("1//refresco").catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: "YOUTUBE_UNAVAILABLE", retriable: true });
    expect(youtube.isRejected(caught)).toBe(false);
  });

  it("revocar: manda el token a Google; uno que ya no sirve cuenta como revocado", async () => {
    let call = 0;
    server.use(
      http.post(REVOKE_URL, () =>
        call++ === 0
          ? new HttpResponse(null, { status: 200 })
          : HttpResponse.json({ error: "invalid_token" }, { status: 400 }),
      ),
    );
    await auth().revoke("1//refresco");
    await auth().revoke("1//refresco");
    const requests = await recorded();
    expect(requests.map((request) => request.form?.get("token"))).toEqual([
      "1//refresco",
      "1//refresco",
    ]);
    expect(requests[0]?.url.search).toBe("");
  });

  it("revocar con Google caído: el error sube, sin el token", async () => {
    server.use(http.post(REVOKE_URL, () => new HttpResponse(null, { status: 503 })));
    const caught = await auth()
      .revoke("1//refresco-secreto")
      .catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: "YOUTUBE_UNAVAILABLE", retriable: true });
    expect(errorText(caught)).not.toContain("refresco-secreto");
  });
});
