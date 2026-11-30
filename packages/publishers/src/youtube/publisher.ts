import {
  type AbortSignalLike,
  AppError,
  checkPublishInput,
  type DirectPublisher,
  isAppError,
  type PublicationOperations,
  type PublishContext,
  type PublishInput,
  type PublishIssue,
  type PublishMediaItem,
  type PublishResult,
  type PublishValidation,
  platformContextOf,
  splitYouTubeText,
  youtubePrivacyOf,
  youtubeShortUrl,
  youtubeWatchUrl,
} from "@agentsales/core";
import { z } from "zod";
import {
  YOUTUBE_CATEGORY_ID,
  YOUTUBE_LIMITS,
  YOUTUBE_STATUS_POLL,
  YOUTUBE_UPLOAD_RETRY_DELAYS_MS,
  YOUTUBE_UPLOAD_TIMEOUT_MS,
} from "./constants.js";
import {
  createYouTubeContent,
  type UploadState,
  type VideoStatus,
  type YouTubeContentClient,
  type YouTubeVideoResource,
} from "./content.js";
import { isYouTubeTokenRejected, YOUTUBE_ERRORS } from "./errors.js";

/** Un hecho del intento (sin la publicación). */
export type YouTubePublishEvent =
  | { kind: "token_rejected_retry"; call: string }
  | { kind: "session_started"; total: number }
  | { kind: "session_resumed"; received: number; total: number }
  | { kind: "session_expired"; restart: boolean }
  | { kind: "upload_retry"; attempt: number; httpStatus: number | null }
  | { kind: "uploaded"; videoId: string; bytes: number }
  | { kind: "status"; videoId: string; status: string; checks: number };

/** Lo que pasa en un intento y va al log del worker: solo ids, códigos y cifras (nunca la URL). */
export type YouTubePublishNote = { publicationId: string } & YouTubePublishEvent;

/** Lee el video de R2 desde un byte hasta el final, en streaming (nunca entero en memoria). */
export type ReadVideoStream = (
  item: PublishMediaItem,
  from: number,
  options: { signal?: AbortSignalLike },
) => Promise<ReadableStream<Uint8Array>>;

export type YouTubePublisherOptions = {
  /** Por defecto `createYouTubeContent()`. */
  content?: YouTubeContentClient;
  /** Por defecto `readVideoStream` (con `fetch` y `Range` sobre la URL firmada de R2). */
  readStream?: ReadVideoStream;
  /** Las esperas antes de reintentar la subida (para los tests). */
  uploadRetryDelaysMs?: readonly number[];
  /** Las esperas entre consultas del estado (para los tests). */
  pollDelaysMs?: readonly number[];
  /** Consultas seguidas sin el video antes de `YOUTUBE_NOT_FOUND` (para los tests). */
  missingLimit?: number;
  sleep?: (ms: number, signal?: AbortSignalLike) => Promise<void>;
  onNote?: (note: YouTubePublishNote) => void;
  now?: () => Date;
};

/**
 * Lo que guarda el publisher en `publications.progress` (al lado del "enviando" de ADR-0029 punto 8,
 * `send`): la sesión de subida (`sessionUrl`, la `Location` de Google: un secreto de vida finita que
 * no sale de la base; nunca va a un log, un error ni a la API), el tamaño, si había un `PUT` con
 * bytes en curso (`inFlight`) y el video, cuando YouTube lo devolvió.
 */
const youtubeProgressSchema = z.object({
  startedAt: z.iso.datetime(),
  sessionUrl: z.string().startsWith("https://").nullable(),
  total: z.number().int().positive(),
  inFlight: z.boolean(),
  videoId: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .nullable(),
});
type YouTubeProgress = z.infer<typeof youtubeProgressSchema>;

/** El progreso propio de un intento anterior, o `null` (sin progreso o de otra forma). */
function previousProgress(progress: unknown): YouTubeProgress | null {
  if (progress === null || typeof progress !== "object" || !("youtube" in progress)) return null;
  const parsed = youtubeProgressSchema.safeParse(progress.youtube);
  if (!parsed.success) throw YOUTUBE_ERRORS.outcomeUnknown("progress_unreadable");
  return parsed.data;
}

/** El video del input: el único medio, si es un video. */
export function youtubeVideoOf(input: Pick<PublishInput, "media">): PublishMediaItem | null {
  const [only, ...rest] = input.media;
  return only !== undefined && rest.length === 0 && only.kind === "video" ? only : null;
}

/**
 * Si YouTube lo trata como Short (`youtube.md` §4.2): vertical o cuadrado y de hasta 3 minutos,
 * según lo que midió el procesamiento del medio. Sin medidas, no (el enlace `watch` sirve igual).
 */
export function isYouTubeShort(video: Pick<PublishMediaItem, "width" | "height" | "durationS">) {
  return (
    video.width !== null &&
    video.height !== null &&
    video.durationS !== null &&
    video.height >= video.width &&
    video.durationS <= YOUTUBE_LIMITS.shortSeconds
  );
}

/** El enlace que se guarda: el de Short si lo es; si no, el de `watch`. */
export const youtubeLinkOf = (
  video: Pick<PublishMediaItem, "width" | "height" | "durationS">,
  videoId: string,
) => (isYouTubeShort(video) ? youtubeShortUrl(videoId) : youtubeWatchUrl(videoId));

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/**
 * Lo que YouTube no aceptaría (pura, sin red; la usa también `withDryRun`): **solo video** (ADR-0045
 * punto 1), uno solo, de hasta 256 GB; la primera línea del texto es el título (no vacío, hasta 100
 * caracteres, sin `<` ni `>`) y el resto la descripción (hasta 5.000 bytes, sin `<` ni `>`).
 */
export function validateYouTubeInput(input: PublishInput): PublishValidation {
  const issues: PublishIssue[] = [];
  const videos = input.media.filter((item) => item.kind === "video");
  if (videos.length === 0) {
    issues.push({
      code: "YOUTUBE_VIDEO_REQUIRED",
      message: "YouTube publica solo video: el post necesita un video",
    });
  } else if (input.media.length > 1) {
    issues.push({
      code: "YOUTUBE_ONE_VIDEO_ONLY",
      message: "A YouTube va un solo video, sin imágenes",
    });
  }
  const video = youtubeVideoOf(input);
  if (video !== null && (video.bytes <= 0 || video.bytes > YOUTUBE_LIMITS.videoBytes)) {
    issues.push({
      code: "YOUTUBE_VIDEO_TOO_LARGE",
      message: "El video pesa más de los 256 GB que acepta YouTube",
    });
  }
  const { title, description } = splitYouTubeText(input.caption);
  if (title === "" || [...title].length > YOUTUBE_LIMITS.titleChars || /[<>]/.test(title)) {
    issues.push({
      code: "YOUTUBE_TITLE_INVALID",
      message:
        "La primera línea del texto es el título: no puede ir vacía, pasar de 100 caracteres ni llevar < o >",
    });
  }
  if (utf8Bytes(description) > YOUTUBE_LIMITS.descriptionBytes || /[<>]/.test(description)) {
    issues.push({
      code: "YOUTUBE_DESCRIPTION_INVALID",
      message:
        "La descripción (lo que va después de la primera línea) pasa de los 5.000 bytes de YouTube o lleva < o >",
    });
  }
  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}

/** El recurso `video` del input (ADR-0045 y spec F9.8 §2: los valores fijos de la subida). */
export function youtubeResourceOf(
  input: PublishInput,
  privacy: YouTubeVideoResource["status"]["privacyStatus"],
): YouTubeVideoResource {
  const { title, description } = splitYouTubeText(input.caption);
  const language = input.language ?? "es";
  return {
    snippet: {
      title,
      description,
      categoryId: YOUTUBE_CATEGORY_ID,
      defaultLanguage: language,
      defaultAudioLanguage: language,
    },
    status: {
      privacyStatus: privacy,
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: false,
      paidProductPlacementDetails: { hasPaidProductPlacement: false },
    },
  };
}

/**
 * Lee el video de R2 desde `from` hasta el final con `Range` (206; un 200 solo desde el byte 0),
 * en streaming. Ningún error lleva la URL: `YOUTUBE_MEDIA_UNAVAILABLE` (reintentable).
 */
export const readVideoStream: ReadVideoStream = async (item, from, { signal } = {}) => {
  if (signal?.aborted) throw YOUTUBE_ERRORS.aborted();
  const timeout = AbortSignal.timeout(YOUTUBE_UPLOAD_TIMEOUT_MS);
  const signals = signal === undefined ? [timeout] : [timeout, signal as AbortSignal];
  let response: Response;
  try {
    response = await fetch(item.url, {
      headers: from === 0 ? {} : { range: `bytes=${from}-` },
      redirect: "error",
      signal: AbortSignal.any(signals),
    });
  } catch {
    if (signal?.aborted) throw YOUTUBE_ERRORS.aborted();
    throw YOUTUBE_ERRORS.mediaUnavailable(item.mediaId, timeout.aborted ? "timeout" : "network");
  }
  const ok = response.status === 206 || (response.status === 200 && from === 0);
  if (!ok || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    throw YOUTUBE_ERRORS.mediaUnavailable(
      item.mediaId,
      response.ok ? "range_ignored" : `http_${response.status}`,
    );
  }
  return response.body;
};

/** Espera `ms` o corta con la señal (`YOUTUBE_ABORTED`). */
function abortableSleep(ms: number, signal?: AbortSignalLike): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(YOUTUBE_ERRORS.aborted());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(YOUTUBE_ERRORS.aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * El flujo del video con un contador: cuántos bytes ya tomó `fetch` para enviar. Si los tomó todos,
 * un corte después es «después del último byte» y la sesión decide si el video quedó.
 */
function counted(source: ReadableStream<Uint8Array>) {
  const reader = source.getReader();
  const state = { sent: 0, done: false };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        state.done = true;
        controller.close();
        return;
      }
      state.sent += value.byteLength;
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
  return { stream, state };
}

/** Los errores de la subida que piden consultar la sesión y seguir: un 5xx, un corte o un tope. */
const isTransientUploadError = (caught: unknown): caught is AppError =>
  isAppError(caught) &&
  (caught.code === "YOUTUBE_UNAVAILABLE" || caught.code === "YOUTUBE_UNREACHABLE");

/** Un estado del procesamiento que ya no va a cambiar mal: el video está listo. */
const isProcessed = (status: VideoStatus) =>
  status.uploadStatus === "processed" || status.processingStatus === "succeeded";

/** Un estado final malo: rechazado, falló el procesamiento o se borró. */
const isRejected = (status: VideoStatus) =>
  status.uploadStatus === "rejected" ||
  status.uploadStatus === "failed" ||
  status.uploadStatus === "deleted" ||
  status.processingStatus === "failed" ||
  status.processingStatus === "terminated";

/**
 * Publisher de YouTube (spec F9.8, ADR-0045; `youtube.md` §4): sube el video del post con la subida
 * resumible de `videos.insert` desde R2 en streaming, espera el procesamiento y guarda el enlace
 * (`/shorts/<id>` si es vertical o cuadrado y de hasta 3 min; si no, `watch?v=<id>`). En `dry-run`
 * no se llama (`withDryRun`). Un intento:
 * 1. revisa el input (`validateYouTubeInput`: un video y un título válido);
 * 2. si un intento anterior ya tiene el video, solo vuelve a mirar el estado; si dejó una sesión,
 *    la **consulta** (`PUT` vacío con `Content-Range: bytes *\/TOTAL`) antes de subir: terminada,
 *    sigue con el video; incompleta (308 con `Range`), sigue desde el byte siguiente; caducada
 *    (404), empieza otra, salvo que el `PUT` anterior estuviera en curso (`inFlight`): entonces no
 *    se sabe si quedó y es `YOUTUBE_PUBLISH_OUTCOME_UNKNOWN` (nunca un video duplicado);
 * 3. sin sesión, abre una (`X-Upload-Content-Length`/`Type`, el título y la descripción de la
 *    primera línea y el resto, categoría 28, el idioma del texto, la privacidad de la cuenta y
 *    «hecho para niños», publicidad pagada y contenido sintético en `false`) y guarda su URL en el
 *    progreso **antes** de subir;
 * 4. sube en un `PUT` (en streaming). Un 500, 502, 503 o 504, un corte o un tope esperan (espera
 *    exponencial), consultan la sesión y siguen desde lo recibido; un 404 empieza otra sesión (una
 *    vez); un 401 pide otro token una vez. Si el corte fue **después del último byte** y la consulta
 *    falla o dice caducada, `YOUTUBE_PUBLISH_OUTCOME_UNKNOWN`. Un 4xx de Google (`quotaExceeded`,
 *    sin reintento; `uploadLimitExceeded`; `forbidden`; metadatos inválidos) sube tal cual;
 * 5. con el video, guarda su id y el enlace en el progreso (`send.result`) y consulta el estado
 *    (`videos.list?part=status,processingDetails`) con esperas crecientes: procesado devuelve el
 *    enlace; rechazado o fallido borra el progreso y es `YOUTUBE_VIDEO_REJECTED` con el motivo; si
 *    sigue procesando, `YOUTUBE_STILL_PROCESSING` (reintentable, `waitMinutes`): el reintento vuelve
 *    a mirar sin subir (core lo reprograma como mucho `MAX_LIMIT_WAITS` = 3 veces seguidas y
 *    después la deja `failed`). Si el video no aparece en `videos.list` en `missingLimit` consultas
 *    seguidas, `YOUTUBE_NOT_FOUND` (no reintentable, con el id). Una consulta rechazada que no es pasajera devuelve el enlace igual (el
 *    video ya está en el canal), con una nota.
 * Ningún error, nota ni log lleva un token, la URL de subida ni la de R2.
 */
export function createYouTubePublisher(options: YouTubePublisherOptions = {}): DirectPublisher {
  let content = options.content;
  const readStream = options.readStream ?? readVideoStream;
  const retryDelays = options.uploadRetryDelaysMs ?? YOUTUBE_UPLOAD_RETRY_DELAYS_MS;
  const pollDelays = options.pollDelaysMs ?? YOUTUBE_STATUS_POLL.delaysMs;
  const missingLimit = options.missingLimit ?? YOUTUBE_STATUS_POLL.missingLimit;
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? (() => new Date());

  const publisher: DirectPublisher = {
    platform: "youtube",
    formats: ["post"],
    validate: validateYouTubeInput,
    async publish(input, ctx: PublishContext): Promise<PublishResult> {
      checkPublishInput(publisher, input);
      if (ctx.signal?.aborted) throw YOUTUBE_ERRORS.aborted();
      const video = youtubeVideoOf(input);
      if (video === null) throw YOUTUBE_ERRORS.unexpectedResponse("input");
      content ??= createYouTubeContent();
      const client = content;
      const signalOptions = ctx.signal === undefined ? {} : { signal: ctx.signal };
      const tokens = platformContextOf(ctx).accessToken;
      const note = (event: YouTubePublishEvent) =>
        options.onNote?.({ publicationId: input.publicationId, ...event });
      const total = video.bytes;

      let token = await tokens(signalOptions);
      let tokenRenewed = false;
      /** Una llamada con el token; si YouTube lo rechaza, pide otro y repite una vez. */
      const withToken = async <T>(call: string, fn: (token: string) => Promise<T>): Promise<T> => {
        try {
          return await fn(token);
        } catch (caught) {
          if (!isYouTubeTokenRejected(caught) || tokenRenewed) throw caught;
          tokenRenewed = true;
          note({ kind: "token_rejected_retry", call });
          token = await tokens({ ...signalOptions, rejectedToken: token });
          return fn(token);
        }
      };

      let progress = previousProgress(ctx.progress);
      const save = async (next: YouTubeProgress, videoId?: string): Promise<YouTubeProgress> => {
        progress = next;
        await ctx.saveProgress({
          send: {
            startedAt: next.startedAt,
            ...(videoId === undefined
              ? {}
              : { result: { externalId: videoId, externalUrl: youtubeLinkOf(video, videoId) } }),
          },
          youtube: next,
        });
        return next;
      };

      const openSession = async (): Promise<YouTubeProgress> => {
        const sessionUrl = await withToken("startUpload", (current) =>
          client.startUpload(
            current,
            {
              resource: youtubeResourceOf(input, youtubePrivacyOf(ctx.account.meta)),
              total,
              mime: video.mime,
            },
            signalOptions,
          ),
        );
        note({ kind: "session_started", total });
        const next: YouTubeProgress = {
          startedAt: now().toISOString(),
          sessionUrl,
          total,
          inFlight: false,
          videoId: null,
        };
        // Antes de subir: un reintento consulta esta sesión en vez de abrir otra.
        await save(next);
        return next;
      };

      /** Consulta la sesión; si no se puede y ya se envió todo, no se sabe si el video quedó. */
      const query = async (sessionUrl: string, allSent: boolean): Promise<UploadState> => {
        try {
          return await withToken("querySession", (current) =>
            client.querySession(current, sessionUrl, total, signalOptions),
          );
        } catch (caught) {
          if (allSent) throw YOUTUBE_ERRORS.outcomeUnknown("session_query_failed");
          throw caught;
        }
      };

      let videoId = progress?.videoId ?? null;
      let state: UploadState | null = null;
      let session: YouTubeProgress | null = progress;
      if (videoId === null && session?.sessionUrl != null) {
        // Un intento anterior dejó la sesión: se consulta antes de subir nada. Si la consulta no
        // llega, el error sube (reintentable) sin tocar nada: el próximo intento consulta de nuevo.
        const resumed = await query(session.sessionUrl, false);
        if (resumed.kind === "expired" && session.inFlight) {
          throw YOUTUBE_ERRORS.outcomeUnknown("session_expired_in_flight");
        }
        state = resumed;
        if (resumed.kind === "incomplete") {
          note({ kind: "session_resumed", received: resumed.received, total });
        }
      }

      let restarts = 0;
      let retries = 0;
      while (videoId === null) {
        if (state?.kind === "done") {
          videoId = state.videoId;
          break;
        }
        if (session === null || session.sessionUrl === null || state?.kind === "expired") {
          if (state?.kind === "expired") {
            if (restarts >= 1) throw YOUTUBE_ERRORS.unavailable("upload", "server", 404);
            restarts += 1;
            note({ kind: "session_expired", restart: true });
          }
          session = await openSession();
          state = { kind: "incomplete", received: 0 };
        }
        const sessionUrl = session.sessionUrl as string;
        const offset = state === null ? 0 : state.kind === "incomplete" ? state.received : 0;
        if (offset >= total) {
          // La sesión dice que tiene todo pero no devolvió el video: se pregunta de nuevo.
          state = await query(sessionUrl, true);
          if (state.kind !== "done") throw YOUTUBE_ERRORS.outcomeUnknown("complete_without_video");
          continue;
        }
        const source = await readStream(video, offset, signalOptions);
        const body = counted(source);
        session = await save({ ...session, inFlight: true });
        try {
          state = await client.uploadBytes(
            token,
            sessionUrl,
            { offset, total, mime: video.mime, body: body.stream },
            signalOptions,
          );
        } catch (caught) {
          await body.stream.cancel().catch(() => undefined);
          const allSent = body.state.done || offset + body.state.sent >= total;
          if (isYouTubeTokenRejected(caught) && !tokenRenewed) {
            tokenRenewed = true;
            note({ kind: "token_rejected_retry", call: "upload" });
            token = await tokens({ ...signalOptions, rejectedToken: token });
            state = await query(sessionUrl, allSent);
          } else if (isTransientUploadError(caught) && retries < retryDelays.length) {
            const httpStatus = caught.details?.httpStatus;
            note({
              kind: "upload_retry",
              attempt: retries + 1,
              httpStatus: typeof httpStatus === "number" ? httpStatus : null,
            });
            await sleep(retryDelays[retries] ?? 0, ctx.signal);
            retries += 1;
            state = await query(sessionUrl, allSent);
          } else {
            if (allSent && isTransientUploadError(caught)) {
              // Sin más reintentos y con todo enviado: se pregunta una última vez.
              state = await query(sessionUrl, true);
            } else {
              // Un rechazo de Google (4xx): no quedó nada. Se anota que ya no hay un `PUT` en curso.
              if (isAppError(caught) && !caught.retriable && !isYouTubeTokenRejected(caught)) {
                await save({ ...session, inFlight: false }).catch(() => undefined);
              }
              throw caught;
            }
          }
          if (state.kind === "expired" && allSent) {
            throw YOUTUBE_ERRORS.outcomeUnknown("session_expired_after_upload");
          }
        }
        if (state.kind === "incomplete") {
          session = await save({ ...session, inFlight: false });
          if (state.received <= offset) {
            // Google no recibió nada nuevo: cuenta como un reintento.
            if (retries >= retryDelays.length) {
              throw YOUTUBE_ERRORS.unavailable("upload", "network");
            }
            await sleep(retryDelays[retries] ?? 0, ctx.signal);
            retries += 1;
          }
        }
      }

      if (progress?.videoId !== videoId) {
        note({ kind: "uploaded", videoId, bytes: total });
        await save(
          {
            startedAt: progress?.startedAt ?? now().toISOString(),
            sessionUrl: null,
            total,
            inFlight: false,
            videoId,
          },
          videoId,
        ).catch(() => undefined);
      }
      const link = youtubeLinkOf(video, videoId);
      const published = (notes?: string[]): PublishResult => ({
        externalId: videoId as string,
        externalUrl: link,
        simulated: false,
        ...(notes === undefined ? {} : { notes }),
      });

      let last: VideoStatus | null = null;
      let checks = 0;
      let missing = 0;
      for (const delay of pollDelays) {
        await sleep(delay, ctx.signal);
        try {
          last = await withToken("videoStatus", (current) =>
            client.videoStatus(current, videoId as string, signalOptions),
          );
        } catch (caught) {
          // La red, un tope, un 5xx o el acceso: el reintento vuelve a mirar sin subir. Otro rechazo
          // (por ejemplo, el permiso de leer): el video ya está en el canal.
          if (!isAppError(caught) || caught.retriable || caught.code === "YOUTUBE_AUTH_INVALID") {
            throw caught;
          }
          note({ kind: "status", videoId, status: `error:${caught.code}`, checks });
          return published([
            "El video quedó en YouTube, pero no se pudo leer si terminó de procesarse: míralo en YouTube Studio",
          ]);
        }
        checks += 1;
        missing = last === null ? missing + 1 : 0;
        if (missing >= missingLimit) {
          // No aparece: no se repite sin fin. El progreso conserva el id para revisarlo a mano.
          note({ kind: "status", videoId, status: "MISSING", checks });
          throw new AppError(
            "YOUTUBE_NOT_FOUND",
            `YouTube no muestra el video ${videoId} después de subirlo: revisa el canal en YouTube Studio`,
            { details: { videoId, checks } },
          );
        }
        if (last !== null && (isProcessed(last) || isRejected(last))) break;
      }
      note({ kind: "status", videoId, status: last?.uploadStatus ?? "NONE", checks });

      if (last !== null && isRejected(last)) {
        // El video no va a salir: sin el progreso, un reintento del operador lo sube de nuevo.
        await ctx.saveProgress(null).catch(() => undefined);
        const reason = last.rejectionReason ?? last.failureReason ?? last.processingStatus;
        throw new AppError(
          "YOUTUBE_VIDEO_REJECTED",
          `YouTube rechazó o no pudo procesar el video (${last.uploadStatus}${reason === null ? "" : `: ${reason}`})`,
          {
            details: {
              videoId,
              uploadStatus: last.uploadStatus,
              ...(reason === null ? {} : { reason }),
            },
          },
        );
      }
      if (last !== null && isProcessed(last)) return published();
      throw new AppError(
        "YOUTUBE_STILL_PROCESSING",
        "YouTube sigue procesando el video: se vuelve a mirar en unos minutos, sin subirlo de nuevo",
        {
          retriable: true,
          details: {
            videoId,
            status: last?.uploadStatus ?? null,
            waitMinutes: YOUTUBE_STATUS_POLL.retryMinutes,
          },
        },
      );
    },
  };
  return publisher;
}

/** El id de un video de YouTube que se puede borrar. */
const VIDEO_ID = /^[\w-]{11}$/;

/**
 * Lo que la API hace con lo publicado en YouTube (F9.8-T03): borrar el video al retirarlo
 * (`retirePublication` con `deleteRemote`, solo en `live` y con la cuenta en modo `api`: lo decide
 * core antes). `videos.delete`: 204, o 404 (ya no estaba), es borrado. El token es
 * `ctx.accessToken` (`ensureRotatingAccessToken`); un 401 pide otro y repite **una** vez.
 */
export function createYouTubeOperations({
  content = createYouTubeContent(),
}: {
  content?: YouTubeContentClient;
} = {}): Required<Pick<PublicationOperations, "remove">> {
  return {
    async remove(ref, ctx) {
      if (!VIDEO_ID.test(ref.externalId)) {
        throw new AppError(
          "RETIRE_DELETE_UNSUPPORTED",
          "Esta publicación de YouTube no tiene el id del video: bórralo a mano en YouTube Studio",
        );
      }
      const signal = ctx.signal === undefined ? {} : { signal: ctx.signal };
      const accessToken = await ctx.accessToken(signal);
      try {
        await content.deleteVideo(accessToken, ref.externalId, signal);
      } catch (caught) {
        if (!isYouTubeTokenRejected(caught)) throw caught;
        const renewed = await ctx.accessToken({ ...signal, rejectedToken: accessToken });
        await content.deleteVideo(renewed, ref.externalId, signal);
      }
    },
  };
}
