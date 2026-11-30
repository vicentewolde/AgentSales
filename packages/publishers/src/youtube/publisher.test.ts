import {
  isAppError,
  type PlatformAccount,
  type PlatformContext,
  type PublishContext,
  type PublishInput,
  type PublishMediaItem,
  withDryRun,
} from "@agentsales/core";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { errorText, usePlatformServer } from "../../test/msw-server.js";
import {
  createYouTubeOperations,
  createYouTubePublisher,
  validateYouTubeInput,
  type YouTubePublishNote,
} from "./publisher.js";

// F9.8-T03: contratos del publisher de YouTube con msw (la subida resumible, el estado y borrar).
// Ninguna petición sale a Google ni a R2: una sin handler falla el test (`usePlatformServer`).

const API = "https://www.googleapis.com";
const START = `${API}/upload/youtube/v3/videos`;
const VIDEOS = `${API}/youtube/v3/videos`;
const SESSION = `${API}/upload/youtube/v3/videos?uploadType=resumable&upload_id=sesion-secreta-1`;
const SESSION_2 = `${API}/upload/youtube/v3/videos?uploadType=resumable&upload_id=sesion-secreta-2`;
const R2 = "https://r2.test";
const VIDEO_PATH = "/posts/p1/original/video.mp4";
const TOKEN = "ya29.token-de-prueba";
const NEW_TOKEN = "ya29.token-renovado";
const VIDEO_ID = "abcDEF12345";
const TOTAL = 25;

const { server, recorded } = usePlatformServer();

const account: PlatformAccount = {
  id: "cuenta-youtube",
  brokerId: "marca",
  platform: "youtube",
  externalAccountId: "UC123",
  displayName: "AgentPey",
  status: "connected",
  tokenExpiresAt: null,
  meta: { channelTitle: "AgentPey", privacy: "unlisted" },
  hasCredentials: true,
  createdAt: new Date("2026-11-30T12:00:00Z"),
  updatedAt: new Date("2026-11-30T12:00:00Z"),
};

const videoBytes = (n: number) => Uint8Array.from({ length: n }, (_, index) => index % 256);

const video = (overrides: Partial<PublishMediaItem> = {}): PublishMediaItem => ({
  mediaId: "vid-1",
  kind: "video",
  mime: "video/mp4",
  storagePath: "posts/p1/original/video.mp4",
  url: `${R2}${VIDEO_PATH}?X-Amz-Signature=firma-r2`,
  bytes: TOTAL,
  width: 1080,
  height: 1920,
  durationS: 30,
  ...overrides,
});

const input = (overrides: Partial<PublishInput> = {}): PublishInput => ({
  publicationId: "pub-1",
  platform: "youtube",
  format: "post",
  title: null,
  caption: "Cómo publicamos un Short\n\nLa descripción del video.\n\n#agentpey",
  language: "es",
  media: [video()],
  ...overrides,
});

function context(progress: unknown = null, meta: Record<string, unknown> = account.meta) {
  const saved: unknown[] = [];
  const tokenCalls: Array<{ rejectedToken?: string }> = [];
  const ctx: PublishContext & { saved: unknown[]; tokenCalls: typeof tokenCalls } = {
    account: { ...account, meta },
    accessToken: async (options) => {
      tokenCalls.push({
        ...(options?.rejectedToken === undefined ? {} : { rejectedToken: options.rejectedToken }),
      });
      return options?.rejectedToken === undefined ? TOKEN : NEW_TOKEN;
    },
    progress,
    saved,
    tokenCalls,
    async saveProgress(next) {
      saved.push(structuredClone(next));
      ctx.progress = next;
    },
  };
  return ctx;
}

/** R2 simulado: el video entero (200) o desde un byte (`Range: bytes=N-`, 206). */
function fakeR2() {
  const bytes = videoBytes(TOTAL);
  server.use(
    http.get(`${R2}${VIDEO_PATH}`, ({ request }) => {
      const range = request.headers.get("range");
      const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
      return from === 0
        ? new HttpResponse(bytes, { status: 200 })
        : new HttpResponse(bytes.slice(from), {
            status: 206,
            headers: { "content-range": `bytes ${from}-${TOTAL - 1}/${TOTAL}` },
          });
    }),
  );
}

type Upload = { offset: string; range: string | null; bytes: number[]; session: string };

type GoogleFake = {
  /** Abrir la sesión; `undefined` deja la respuesta por defecto (200 con la `Location`). */
  start?: (call: number) => Response | undefined;
  /** El `PUT` con bytes (`call` cuenta desde 0); por defecto 201 con el video. */
  upload?: (call: number, body: Uint8Array) => Response | Promise<Response>;
  /** El `PUT` vacío de consulta; por defecto 201 con el video. */
  query?: (call: number) => Response;
  status?: (call: number) => Response;
};

const created = () => HttpResponse.json({ id: VIDEO_ID, kind: "youtube#video" }, { status: 201 });
const resume = (lastByte: number) =>
  new HttpResponse(null, { status: 308, headers: { range: `bytes=0-${lastByte}` } });
const statusOf = (uploadStatus: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json({ items: [{ id: VIDEO_ID, status: { uploadStatus, ...extra } }] });
const googleError = (code: number, reason: string) =>
  HttpResponse.json(
    { error: { code, message: "mensaje de Google con datos", errors: [{ reason }] } },
    { status: code },
  );

function fakeGoogle(fake: GoogleFake = {}) {
  const uploads: Upload[] = [];
  const counts = { start: 0, upload: 0, query: 0, status: 0 };
  let sessions = 0;
  const onSession = async (request: Request) => {
    const range = request.headers.get("content-range");
    if (range?.startsWith("bytes */") === true) {
      const call = counts.query++;
      return fake.query?.(call) ?? created();
    }
    const body = new Uint8Array(await request.arrayBuffer());
    uploads.push({
      offset: /^bytes (\d+)-/.exec(range ?? "")?.[1] ?? "?",
      range,
      bytes: [...body],
      session: new URL(request.url).searchParams.get("upload_id") ?? "",
    });
    const call = counts.upload++;
    return (await fake.upload?.(call, body)) ?? created();
  };
  server.use(
    http.post(START, () => {
      const call = counts.start++;
      const response = fake.start?.(call);
      if (response !== undefined) return response;
      sessions += 1;
      return new HttpResponse(null, {
        status: 200,
        headers: { location: sessions === 1 ? SESSION : SESSION_2 },
      });
    }),
    http.put(START, ({ request }) => onSession(request)),
    http.get(VIDEOS, () => {
      const call = counts.status++;
      return fake.status?.(call) ?? statusOf("processed");
    }),
  );
  return { uploads, counts };
}

const publisher = (notes: YouTubePublishNote[] = []) =>
  createYouTubePublisher({
    sleep: async () => undefined,
    pollDelaysMs: [1, 1, 1],
    uploadRetryDelaysMs: [1, 1, 1],
    onNote: (note) => notes.push(note),
    now: () => new Date("2026-11-30T15:00:00Z"),
  });

describe("validateYouTubeInput (F9.8-T03)", () => {
  it("un video y un título válido", () => {
    expect(validateYouTubeInput(input())).toEqual({ ok: true });
  });

  it("sin video, más de un medio, título vacío o largo y descripción con < >", () => {
    const image = { ...video(), mediaId: "img", kind: "image" as const, mime: "image/jpeg" };
    const codes = (value: PublishInput) => {
      const result = validateYouTubeInput(value);
      return result.ok ? [] : result.issues.map((issue) => issue.code);
    };
    expect(codes(input({ media: [image] }))).toEqual(["YOUTUBE_VIDEO_REQUIRED"]);
    expect(codes(input({ media: [video(), image] }))).toEqual(["YOUTUBE_ONE_VIDEO_ONLY"]);
    expect(codes(input({ caption: "\n\n" }))).toEqual(["YOUTUBE_TITLE_INVALID"]);
    expect(codes(input({ caption: `${"a".repeat(101)}\nok` }))).toEqual(["YOUTUBE_TITLE_INVALID"]);
    expect(codes(input({ caption: "Título\n<b>" }))).toEqual(["YOUTUBE_DESCRIPTION_INVALID"]);
    // 5.000 bytes, no caracteres: 2.501 «ñ» son 5.002 bytes.
    expect(codes(input({ caption: `Título\n${"ñ".repeat(2501)}` }))).toEqual([
      "YOUTUBE_DESCRIPTION_INVALID",
    ]);
  });
});

describe("createYouTubePublisher · subida resumible (F9.8-T03)", () => {
  it("sesión y PUT en un trozo: metadatos, el progreso antes de subir y el enlace del Short", async () => {
    fakeR2();
    const google = fakeGoogle();
    const ctx = context();

    const result = await publisher().publish(input(), ctx);

    expect(result).toEqual({
      externalId: VIDEO_ID,
      externalUrl: `https://www.youtube.com/shorts/${VIDEO_ID}`,
      simulated: false,
    });
    const requests = await recorded();
    const start = requests.find((request) => request.method === "POST");
    expect(start?.url.searchParams.get("uploadType")).toBe("resumable");
    expect(start?.url.searchParams.get("part")).toBe("snippet,status");
    expect(start?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(start?.json).toEqual({
      snippet: {
        title: "Cómo publicamos un Short",
        description: "La descripción del video.\n\n#agentpey",
        categoryId: "28",
        defaultLanguage: "es",
        defaultAudioLanguage: "es",
      },
      status: {
        privacyStatus: "unlisted",
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: false,
        paidProductPlacementDetails: { hasPaidProductPlacement: false },
      },
    });
    expect(google.uploads).toEqual([
      {
        offset: "0",
        range: `bytes 0-24/${TOTAL}`,
        bytes: [...videoBytes(TOTAL)],
        session: "sesion-secreta-1",
      },
    ]);
    // La sesión quedó guardada antes del PUT, y al final el video con su enlace.
    expect(ctx.saved[0]).toMatchObject({
      youtube: { sessionUrl: SESSION, total: TOTAL, inFlight: false, videoId: null },
    });
    expect(ctx.progress).toMatchObject({
      send: {
        result: { externalId: VIDEO_ID, externalUrl: `https://www.youtube.com/shorts/${VIDEO_ID}` },
      },
      youtube: { sessionUrl: null, videoId: VIDEO_ID },
    });
  });

  it("un video horizontal o de más de 3 minutos guarda el enlace watch; la privacidad sale de la cuenta", async () => {
    fakeR2();
    fakeGoogle();
    const wide = await publisher().publish(
      input({ media: [video({ width: 1920, height: 1080 })] }),
      context(null, { privacy: "public" }),
    );
    expect(wide.externalUrl).toBe(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
    const start = (await recorded()).find((request) => request.method === "POST");
    expect(start?.json).toMatchObject({ status: { privacyStatus: "public" } });
  });

  it("reanuda con 308 y Range: sigue desde el byte siguiente", async () => {
    fakeR2();
    const google = fakeGoogle({ upload: (call) => (call === 0 ? resume(9) : created()) });

    const result = await publisher().publish(input(), context());

    expect(result.externalId).toBe(VIDEO_ID);
    expect(google.uploads.map((upload) => upload.range)).toEqual([
      "bytes 0-24/25",
      "bytes 10-24/25",
    ]);
    expect(google.uploads[1]?.bytes).toEqual([...videoBytes(TOTAL).slice(10)]);
  });

  it("503: espera, consulta la sesión y sigue desde lo recibido", async () => {
    fakeR2();
    const notes: YouTubePublishNote[] = [];
    const google = fakeGoogle({
      upload: (call) => (call === 0 ? googleError(503, "backendError") : created()),
      query: () => resume(4),
    });

    await publisher(notes).publish(input(), context());

    expect(google.counts.query).toBe(1);
    expect(google.uploads.map((upload) => upload.range)).toEqual([
      "bytes 0-24/25",
      "bytes 5-24/25",
    ]);
    expect(notes).toContainEqual({
      publicationId: "pub-1",
      kind: "upload_retry",
      attempt: 1,
      httpStatus: 503,
    });
  });

  it("404 en la URL de subida: empieza otra sesión desde cero", async () => {
    fakeR2();
    const google = fakeGoogle({
      upload: (call) => (call === 0 ? new HttpResponse(null, { status: 404 }) : created()),
    });

    await publisher().publish(input(), context());

    expect(google.counts.start).toBe(2);
    expect(google.uploads.map((upload) => [upload.session, upload.range])).toEqual([
      ["sesion-secreta-1", "bytes 0-24/25"],
      ["sesion-secreta-2", "bytes 0-24/25"],
    ]);
  });

  it("corte después del último byte: consulta la sesión y, si quedó, no sube de nuevo", async () => {
    fakeR2();
    const google = fakeGoogle({ upload: () => HttpResponse.error() });

    const result = await publisher().publish(input(), context());

    expect(result.externalId).toBe(VIDEO_ID);
    expect(google.uploads).toHaveLength(1);
    expect(google.counts.query).toBe(1);
  });

  it("corte después del último byte y la consulta no responde: YOUTUBE_PUBLISH_OUTCOME_UNKNOWN", async () => {
    fakeR2();
    const google = fakeGoogle({
      upload: () => HttpResponse.error(),
      query: () => HttpResponse.error(),
    });
    const ctx = context();

    const caught = await publisher()
      .publish(input(), ctx)
      .catch((error: unknown) => error);

    expect(caught).toMatchObject({ code: "YOUTUBE_PUBLISH_OUTCOME_UNKNOWN", retriable: false });
    expect(google.uploads).toHaveLength(1);
    expect(google.counts.status).toBe(0);
    // Nada secreto en el error: ni el token, ni la sesión, ni la URL de R2.
    const text = errorText(caught);
    for (const secret of [TOKEN, "sesion-secreta", "firma-r2"]) expect(text).not.toContain(secret);
  });

  it("un reintento con la sesión de un PUT que quedó en curso y caducada: no sabe si quedó", async () => {
    const google = fakeGoogle({ query: () => new HttpResponse(null, { status: 404 }) });
    const previous = {
      send: { startedAt: "2026-11-30T14:00:00.000Z" },
      youtube: {
        startedAt: "2026-11-30T14:00:00.000Z",
        sessionUrl: SESSION,
        total: TOTAL,
        inFlight: true,
        videoId: null,
      },
    };

    await expect(publisher().publish(input(), context(previous))).rejects.toMatchObject({
      code: "YOUTUBE_PUBLISH_OUTCOME_UNKNOWN",
    });
    expect(google.uploads).toHaveLength(0);
    expect(google.counts.start).toBe(0);
  });

  it("un reintento cuya consulta de la sesión no llega: el error sube reintentable, sin subir nada", async () => {
    const google = fakeGoogle({ query: () => googleError(503, "backendError") });
    const previous = {
      send: { startedAt: "2026-11-30T14:00:00.000Z" },
      youtube: {
        startedAt: "2026-11-30T14:00:00.000Z",
        sessionUrl: SESSION,
        total: TOTAL,
        inFlight: true,
        videoId: null,
      },
    };
    await expect(publisher().publish(input(), context(previous))).rejects.toMatchObject({
      code: "YOUTUBE_UNAVAILABLE",
      retriable: true,
    });
    expect(google.uploads).toHaveLength(0);
    expect(google.counts.start).toBe(0);
  });

  it("un reintento con la sesión incompleta la reanuda sin abrir otra", async () => {
    fakeR2();
    const google = fakeGoogle({ query: () => resume(19) });
    const previous = {
      send: { startedAt: "2026-11-30T14:00:00.000Z" },
      youtube: {
        startedAt: "2026-11-30T14:00:00.000Z",
        sessionUrl: SESSION,
        total: TOTAL,
        inFlight: true,
        videoId: null,
      },
    };

    await publisher().publish(input(), context(previous));

    expect(google.counts.start).toBe(0);
    expect(google.uploads.map((upload) => upload.range)).toEqual(["bytes 20-24/25"]);
  });

  it("un reintento con el video ya subido solo vuelve a mirar el estado", async () => {
    const google = fakeGoogle();
    const previous = {
      send: { startedAt: "2026-11-30T14:00:00.000Z" },
      youtube: {
        startedAt: "2026-11-30T14:00:00.000Z",
        sessionUrl: null,
        total: TOTAL,
        inFlight: false,
        videoId: VIDEO_ID,
      },
    };

    const result = await publisher().publish(input(), context(previous));

    expect(result.externalId).toBe(VIDEO_ID);
    expect(google.counts).toEqual({ start: 0, upload: 0, query: 0, status: 1 });
  });

  it.each([
    "https://evil.example/upload?upload_id=x",
    "https://googleapis.com.evil.example/upload",
    "http://www.googleapis.com/upload/youtube/v3/videos?upload_id=x",
    "https://usuario@www.googleapis.com/upload",
  ])(
    "una Location que no es de googleapis.com (%s): YOUTUBE_UNEXPECTED_RESPONSE, sin mandarle el token",
    async (location) => {
      fakeR2();
      const google = fakeGoogle({
        start: () => new HttpResponse(null, { status: 200, headers: { location } }),
      });
      await expect(publisher().publish(input(), context())).rejects.toMatchObject({
        code: "YOUTUBE_UNEXPECTED_RESPONSE",
        details: { reason: "location_untrusted" },
      });
      expect(google.uploads).toHaveLength(0);
      const hosts = (await recorded()).map((request) => request.url.hostname);
      expect(hosts.every((host) => host === "www.googleapis.com" || host === "r2.test")).toBe(true);
    },
  );

  it("quotaExceeded: YOUTUBE_QUOTA_EXCEEDED sin reintento y sin subir nada", async () => {
    const google = fakeGoogle({ start: () => googleError(403, "quotaExceeded") });

    const caught = await publisher()
      .publish(input(), context())
      .catch((error: unknown) => error);

    expect(caught).toMatchObject({ code: "YOUTUBE_QUOTA_EXCEEDED", retriable: false });
    expect(google.uploads).toHaveLength(0);
    expect(errorText(caught)).not.toContain("mensaje de Google");
  });

  it.each([
    ["uploadLimitExceeded", 400, "YOUTUBE_UPLOAD_LIMIT"],
    ["forbidden", 403, "YOUTUBE_FORBIDDEN"],
    ["invalidTitle", 400, "YOUTUBE_INVALID_METADATA"],
    ["invalidDescription", 400, "YOUTUBE_INVALID_METADATA"],
  ])("%s al abrir la sesión: %s", async (reason, status, code) => {
    fakeGoogle({ start: () => googleError(status, reason) });
    await expect(publisher().publish(input(), context())).rejects.toMatchObject({
      code,
      retriable: false,
    });
  });

  it("401 al abrir la sesión: pide otro token una vez y sigue", async () => {
    fakeR2();
    fakeGoogle({ start: (call) => (call === 0 ? googleError(401, "authError") : undefined) });
    const ctx = context();

    await publisher().publish(input(), ctx);

    expect(ctx.tokenCalls).toEqual([{}, { rejectedToken: TOKEN }]);
    const upload = (await recorded()).find((request) => request.method === "PUT");
    expect(upload?.authorization).toBe(`Bearer ${NEW_TOKEN}`);
  });
});

describe("createYouTubePublisher · procesamiento (F9.8-T03)", () => {
  it("espera a processed", async () => {
    fakeR2();
    const google = fakeGoogle({
      status: (call) => (call < 2 ? statusOf("uploaded") : statusOf("processed")),
    });
    const result = await publisher().publish(input(), context());
    expect(result.externalId).toBe(VIDEO_ID);
    expect(google.counts.status).toBe(3);
  });

  it("rejected: YOUTUBE_VIDEO_REJECTED con el motivo y sin el progreso", async () => {
    fakeR2();
    fakeGoogle({ status: () => statusOf("rejected", { rejectionReason: "duplicate" }) });
    const ctx = context();

    const caught = await publisher()
      .publish(input(), ctx)
      .catch((error: unknown) => error);

    expect(caught).toMatchObject({
      code: "YOUTUBE_VIDEO_REJECTED",
      retriable: false,
      details: { videoId: VIDEO_ID, uploadStatus: "rejected", reason: "duplicate" },
    });
    expect(ctx.progress).toBeNull();
  });

  it("failed: también YOUTUBE_VIDEO_REJECTED", async () => {
    fakeR2();
    fakeGoogle({ status: () => statusOf("failed", { failureReason: "codec" }) });
    await expect(publisher().publish(input(), context())).rejects.toMatchObject({
      code: "YOUTUBE_VIDEO_REJECTED",
      details: { reason: "codec" },
    });
  });

  it("si el video no aparece en varias consultas seguidas: YOUTUBE_NOT_FOUND con su id, sin reintento", async () => {
    fakeR2();
    const google = fakeGoogle({ status: () => HttpResponse.json({ items: [] }) });
    const ctx = context();

    const caught = await createYouTubePublisher({
      sleep: async () => undefined,
      pollDelaysMs: [1, 1, 1, 1, 1],
      missingLimit: 3,
    })
      .publish(input(), ctx)
      .catch((error: unknown) => error);

    expect(caught).toMatchObject({
      code: "YOUTUBE_NOT_FOUND",
      retriable: false,
      details: { videoId: VIDEO_ID, checks: 3 },
    });
    expect((caught as Error).message).toContain(VIDEO_ID);
    expect(google.counts.status).toBe(3);
    // El progreso conserva el video: un reintento del operador solo vuelve a mirar.
    expect(ctx.progress).toMatchObject({ youtube: { videoId: VIDEO_ID } });
  });

  it("un video que tarda en aparecer y después se procesa no es NOT_FOUND", async () => {
    fakeR2();
    fakeGoogle({
      status: (call) => (call < 2 ? HttpResponse.json({ items: [] }) : statusOf("processed")),
    });
    const result = await createYouTubePublisher({
      sleep: async () => undefined,
      pollDelaysMs: [1, 1, 1, 1],
      missingLimit: 3,
    }).publish(input(), context());
    expect(result.externalId).toBe(VIDEO_ID);
  });

  it("si sigue procesando: YOUTUBE_STILL_PROCESSING reintentable, con el video en el progreso", async () => {
    fakeR2();
    fakeGoogle({ status: () => statusOf("uploaded") });
    const ctx = context();

    const caught = await publisher()
      .publish(input(), ctx)
      .catch((error: unknown) => error);

    expect(isAppError(caught) && caught.retriable).toBe(true);
    expect(caught).toMatchObject({
      code: "YOUTUBE_STILL_PROCESSING",
      details: { videoId: VIDEO_ID, waitMinutes: 5 },
    });
    expect(ctx.progress).toMatchObject({ youtube: { videoId: VIDEO_ID } });
  });
});

describe("dry-run (F9.8-T03)", () => {
  it("no llama a Google ni a R2", async () => {
    const result = await withDryRun(publisher()).publish(input(), context());
    expect(result).toMatchObject({ simulated: true });
    expect(await recorded()).toEqual([]);
  });
});

describe("createYouTubeOperations · remove (F9.8-T03)", () => {
  const platformContext = (): PlatformContext & { calls: Array<{ rejectedToken?: string }> } => {
    const calls: Array<{ rejectedToken?: string }> = [];
    return {
      account,
      calls,
      accessToken: async (options) => {
        calls.push(
          options?.rejectedToken === undefined ? {} : { rejectedToken: options.rejectedToken },
        );
        return options?.rejectedToken === undefined ? TOKEN : NEW_TOKEN;
      },
    };
  };
  const ref = { externalId: VIDEO_ID, progress: null };

  it.each([204, 404])("videos.delete responde %s: borrado", async (status) => {
    server.use(http.delete(VIDEOS, () => new HttpResponse(null, { status })));
    await createYouTubeOperations().remove(ref, platformContext());
    const [request] = await recorded();
    expect(request?.url.searchParams.get("id")).toBe(VIDEO_ID);
    expect(request?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("401: pide otro token y repite una vez", async () => {
    let call = 0;
    server.use(
      http.delete(VIDEOS, () =>
        call++ === 0 ? googleError(401, "authError") : new HttpResponse(null, { status: 204 }),
      ),
    );
    const ctx = platformContext();
    await createYouTubeOperations().remove(ref, ctx);
    expect(ctx.calls).toEqual([{}, { rejectedToken: TOKEN }]);
  });

  it("403 forbidden: el error sube", async () => {
    server.use(http.delete(VIDEOS, () => googleError(403, "forbidden")));
    await expect(createYouTubeOperations().remove(ref, platformContext())).rejects.toMatchObject({
      code: "YOUTUBE_FORBIDDEN",
    });
  });

  it("un id que no es de YouTube: RETIRE_DELETE_UNSUPPORTED sin llamar", async () => {
    await expect(
      createYouTubeOperations().remove(
        { externalId: "https://youtu.be/x", progress: null },
        platformContext(),
      ),
    ).rejects.toMatchObject({ code: "RETIRE_DELETE_UNSUPPORTED" });
    expect(await recorded()).toEqual([]);
  });
});
