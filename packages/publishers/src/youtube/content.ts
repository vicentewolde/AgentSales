import { z } from "zod";
import {
  YOUTUBE_API_ORIGIN,
  YOUTUBE_PATHS,
  YOUTUBE_REQUEST_TIMEOUT_MS,
  YOUTUBE_UPLOAD_TIMEOUT_MS,
} from "./constants.js";
import { YOUTUBE_ERRORS, youtubeApiError } from "./errors.js";
import {
  parseYouTubeBody,
  type YouTubeCallOptions,
  type YouTubeRawResponse,
  youtubeApi,
  youtubeFetch,
} from "./http.js";

/** El recurso `video` que se sube (`youtube.md` §4.1): solo lo que AgentSales decide. */
export type YouTubeVideoResource = {
  snippet: {
    title: string;
    description: string;
    categoryId: string;
    defaultLanguage: string;
    defaultAudioLanguage: string;
  };
  status: {
    privacyStatus: "public" | "unlisted" | "private";
    selfDeclaredMadeForKids: false;
    containsSyntheticMedia: false;
    /** Desde el 2026-11-16 ya no vale `false` por defecto: se manda explícito. */
    paidProductPlacementDetails: { hasPaidProductPlacement: false };
  };
};

/**
 * Lo que dijo la sesión de subida: `done` con el id del video (200 o 201); `incomplete` con los
 * bytes que ya tiene (308; `received` es el siguiente byte que espera); `expired` (404: la sesión
 * caducó, se empieza otra).
 */
export type UploadState =
  | { kind: "done"; videoId: string }
  | { kind: "incomplete"; received: number }
  | { kind: "expired" };

/** El estado de un video (`videos.list?part=status,processingDetails`), o `null` si no aparece. */
export type VideoStatus = {
  /** `uploaded`, `processed`, `failed`, `rejected` o `deleted`. */
  uploadStatus: string;
  failureReason: string | null;
  rejectionReason: string | null;
  /** `processing`, `succeeded`, `failed` o `terminated`; `null` si no viene. */
  processingStatus: string | null;
};

export type YouTubeContentClient = {
  /**
   * Abre una sesión de subida resumible (`POST …/upload/youtube/v3/videos?uploadType=resumable`)
   * con el recurso y el tamaño y tipo del video; devuelve su URL (`Location`, un secreto que vive
   * hasta que la sesión caduca).
   */
  startUpload(
    accessToken: string,
    upload: { resource: YouTubeVideoResource; total: number; mime: string },
    options?: YouTubeCallOptions,
  ): Promise<string>;
  /**
   * Un `PUT` a la sesión con los bytes desde `offset` hasta el final (`Content-Range`). Devuelve el
   * estado de la sesión; un 500, 502, 503 o 504 es `YOUTUBE_UNAVAILABLE` (reintentable) y un corte
   * sin respuesta, el error de red: quien llama consulta la sesión antes de seguir.
   */
  uploadBytes(
    accessToken: string,
    sessionUrl: string,
    upload: {
      offset: number;
      total: number;
      mime: string;
      body: ReadableStream<Uint8Array> | Uint8Array;
    },
    options?: YouTubeCallOptions,
  ): Promise<UploadState>;
  /** Consulta la sesión con un `PUT` vacío (`Content-Range: bytes *\/TOTAL`). */
  querySession(
    accessToken: string,
    sessionUrl: string,
    total: number,
    options?: YouTubeCallOptions,
  ): Promise<UploadState>;
  videoStatus(
    accessToken: string,
    videoId: string,
    options?: YouTubeCallOptions,
  ): Promise<VideoStatus | null>;
  /** `videos.delete`: 204, o 404 (ya no está), es borrado. */
  deleteVideo(accessToken: string, videoId: string, options?: YouTubeCallOptions): Promise<void>;
};

export type YouTubeContentOptions = {
  origin?: string;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
};

/** El recurso `video` que devuelve la subida terminada: basta su id. */
const videoResourceSchema = z.object({ id: z.string().regex(/^[\w-]{1,64}$/) });

const statusResponseSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        status: z
          .object({
            uploadStatus: z.string().max(40),
            failureReason: z.string().max(80).optional(),
            rejectionReason: z.string().max(80).optional(),
          })
          .optional(),
        processingDetails: z.object({ processingStatus: z.string().max(40).optional() }).optional(),
      }),
    )
    .optional(),
});

/**
 * Si la URL de la sesión es de Google: `https`, sin usuario, clave ni puerto, en `googleapis.com` o
 * un subdominio. La subida lleva el token en `Authorization`: a otro host no se le manda.
 */
export function isGoogleApisUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    (host === "googleapis.com" || host.endsWith(".googleapis.com"))
  );
}

/** El `Range: bytes=0-N` de un 308: el siguiente byte que espera la sesión (0 si no vino). */
export function receivedOf(headers: Headers): number {
  const range = headers.get("range");
  const match = range === null ? null : /^bytes=0-(\d+)$/.exec(range.trim());
  return match?.[1] === undefined ? 0 : Number(match[1]) + 1;
}

/**
 * El estado de una respuesta de la sesión: 200/201 terminada, 308 incompleta, 404 caducada; lo
 * demás, el error de la API (un 5xx reintentable).
 */
function uploadStateOf(call: string, response: YouTubeRawResponse): UploadState {
  if (response.status === 200 || response.status === 201) {
    return { kind: "done", videoId: parseYouTubeBody(call, videoResourceSchema, response.body).id };
  }
  if (response.status === 308)
    return { kind: "incomplete", received: receivedOf(response.headers) };
  if (response.status === 404) return { kind: "expired" };
  throw youtubeApiError(call, response.status, response.body);
}

/**
 * El cliente de la YouTube Data API v3 (spec F9.8, `youtube.md` §4): la subida resumible, el estado
 * de un video y borrarlo. Todas las llamadas llevan el token en `Authorization`. La URL de la
 * sesión nunca va a un error.
 */
export function createYouTubeContent(options: YouTubeContentOptions = {}): YouTubeContentClient {
  const origin = options.origin ?? YOUTUBE_API_ORIGIN;
  const timeoutMs = options.timeoutMs ?? YOUTUBE_REQUEST_TIMEOUT_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? YOUTUBE_UPLOAD_TIMEOUT_MS;

  return {
    async startUpload(accessToken, { resource, total, mime }, { signal } = {}) {
      const url = new URL(YOUTUBE_PATHS.upload, origin);
      url.searchParams.set("uploadType", "resumable");
      url.searchParams.set("part", "snippet,status");
      const response = await youtubeFetch(
        "startUpload",
        url,
        {
          method: "POST",
          accessToken,
          json: resource,
          headers: {
            "x-upload-content-length": String(total),
            "x-upload-content-type": mime.startsWith("video/") ? mime : "application/octet-stream",
          },
        },
        { signal, timeoutMs },
      );
      if (response.status < 200 || response.status >= 300) {
        throw youtubeApiError("startUpload", response.status, response.body);
      }
      const location = response.headers.get("location");
      if (location === null || !isGoogleApisUrl(location)) {
        // Sin `Location`, o una que no es de Google: nunca se le manda el token.
        throw YOUTUBE_ERRORS.unexpectedResponse(
          "startUpload",
          location === null ? "location_missing" : "location_untrusted",
        );
      }
      return location;
    },

    async uploadBytes(accessToken, sessionUrl, { offset, total, mime, body }, { signal } = {}) {
      const response = await youtubeFetch(
        "upload",
        sessionUrl,
        {
          method: "PUT",
          accessToken,
          headers: {
            "content-type": mime.startsWith("video/") ? mime : "application/octet-stream",
            "content-length": String(total - offset),
            "content-range": `bytes ${offset}-${total - 1}/${total}`,
          },
          body,
        },
        { signal, timeoutMs: uploadTimeoutMs },
      );
      return uploadStateOf("upload", response);
    },

    async querySession(accessToken, sessionUrl, total, { signal } = {}) {
      const response = await youtubeFetch(
        "querySession",
        sessionUrl,
        {
          method: "PUT",
          accessToken,
          headers: { "content-length": "0", "content-range": `bytes */${total}` },
        },
        { signal, timeoutMs },
      );
      return uploadStateOf("querySession", response);
    },

    async videoStatus(accessToken, videoId, { signal } = {}) {
      const url = new URL(YOUTUBE_PATHS.videos, origin);
      url.searchParams.set("part", "status,processingDetails");
      url.searchParams.set("id", videoId);
      const body = await youtubeApi(
        "videoStatus",
        url,
        { method: "GET", accessToken },
        { signal, timeoutMs },
      );
      const item = parseYouTubeBody("videoStatus", statusResponseSchema, body).items?.find(
        (candidate) => candidate.id === videoId,
      );
      if (item?.status === undefined) return null;
      return {
        uploadStatus: item.status.uploadStatus,
        failureReason: item.status.failureReason ?? null,
        rejectionReason: item.status.rejectionReason ?? null,
        processingStatus: item.processingDetails?.processingStatus ?? null,
      };
    },

    async deleteVideo(accessToken, videoId, { signal } = {}) {
      const url = new URL(YOUTUBE_PATHS.videos, origin);
      url.searchParams.set("id", videoId);
      const response = await youtubeFetch(
        "deleteVideo",
        url,
        { method: "DELETE", accessToken },
        { signal, timeoutMs },
      );
      if (response.status === 204 || response.status === 200 || response.status === 404) return;
      throw youtubeApiError("deleteVideo", response.status, response.body);
    },
  };
}
