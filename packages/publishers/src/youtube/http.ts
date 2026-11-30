import type { AbortSignalLike } from "@agentsales/core";
import type { z } from "zod";
import {
  YOUTUBE_ERRORS,
  youtubeApiError,
  youtubeFetchFailure,
  youtubeOAuthError,
} from "./errors.js";

/** Opciones de cada llamada. */
export type YouTubeCallOptions = { signal?: AbortSignalLike };

/** Lo que volvió de Google: el status, las cabeceras y el cuerpo JSON (`null` si no había). */
export type YouTubeRawResponse = { status: number; headers: Headers; body: unknown };

/**
 * Un `fetch` a Google con tope y la señal de quien llama, **sin** decidir si es error: devuelve el
 * status, las cabeceras y el cuerpo leído como JSON (o `null`). Sin respuesta, el error de red
 * (`youtubeFetchFailure`). `redirect: "manual"`: la subida resumible responde `308 Resume
 * Incomplete` (sin `Location`) y no debe seguirse. Nunca pone la URL, el token ni el cuerpo
 * enviado en un error.
 */
export async function youtubeFetch(
  call: string,
  url: string | URL,
  init: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    accessToken?: string;
    headers?: Record<string, string>;
    json?: unknown;
    form?: Record<string, string>;
    body?: ReadableStream<Uint8Array> | Uint8Array;
  },
  { signal, timeoutMs }: { signal?: AbortSignalLike | undefined; timeoutMs: number },
): Promise<YouTubeRawResponse> {
  if (signal?.aborted) throw YOUTUBE_ERRORS.aborted();
  const caller = new AbortController();
  const onAbort = () => caller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = { ...init.headers };
  if (init.accessToken !== undefined) headers.authorization = `Bearer ${init.accessToken}`;
  let body: string | ReadableStream<Uint8Array> | Uint8Array | undefined;
  if (init.form !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  } else if (init.json !== undefined) {
    headers["content-type"] = "application/json; charset=UTF-8";
    body = JSON.stringify(init.json);
  } else if (init.body !== undefined) {
    body = init.body;
  }
  const failure = (caught: unknown) =>
    youtubeFetchFailure(call, caught, {
      aborted: caller.signal.aborted,
      timedOut: timeout.aborted,
    });
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method,
        headers,
        ...(body === undefined ? {} : { body }),
        // Un cuerpo en streaming (el video desde R2) exige `duplex: "half"` en Node.
        ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
        redirect: "manual",
        signal: AbortSignal.any([caller.signal, timeout]),
      } as RequestInit);
    } catch (caught) {
      throw failure(caught);
    }
    let parsed: unknown = null;
    try {
      const text = await response.text();
      try {
        parsed = text === "" ? null : (JSON.parse(text) as unknown);
      } catch {
        // Un cuerpo que no es JSON (un 5xx de un proxy): queda `null` y decide el status.
        parsed = null;
      }
    } catch (caught) {
      throw failure(caught);
    }
    return { status: response.status, headers: response.headers, body: parsed };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Un pedido a la API que debe responder 2xx: si no, `youtubeApiError`. Devuelve el cuerpo. */
export async function youtubeApi(
  call: string,
  url: string | URL,
  init: Parameters<typeof youtubeFetch>[2],
  options: Parameters<typeof youtubeFetch>[3],
): Promise<unknown> {
  const response = await youtubeFetch(call, url, init, options);
  if (response.status < 200 || response.status >= 300) {
    throw youtubeApiError(call, response.status, response.body);
  }
  return response.body;
}

/** Un pedido al OAuth de Google que debe responder 2xx: si no, `youtubeOAuthError`. */
export async function youtubeOAuth(
  call: string,
  url: string | URL,
  form: Record<string, string>,
  options: Parameters<typeof youtubeFetch>[3],
): Promise<unknown> {
  const response = await youtubeFetch(call, url, { method: "POST", form }, options);
  if (response.status < 200 || response.status >= 300) {
    throw youtubeOAuthError(call, response.status, response.body);
  }
  return response.body;
}

/** Lee el cuerpo con su esquema; si no calza, `YOUTUBE_UNEXPECTED_RESPONSE` (sin el cuerpo). */
export function parseYouTubeBody<S extends z.ZodType>(
  call: string,
  schema: S,
  body: unknown,
): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw YOUTUBE_ERRORS.unexpectedResponse(call);
  return parsed.data;
}
