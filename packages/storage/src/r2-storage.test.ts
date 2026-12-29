import { createHash } from "node:crypto";
import { AppError } from "@agentsales/core";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createR2Storage, r2BucketOrigin, readBody, streamFromBody } from "./r2-storage.js";

const ORIGIN = "https://test-bucket.fake-account.r2.cloudflarestorage.com";

const options = {
  accountId: "fake-account",
  accessKeyId: "fake-access-key-id",
  secretAccessKey: "fake-secret-access-key",
  bucket: "test-bucket",
  signedUrlTtlSeconds: 3600,
};

// R2 simulado en memoria: ninguna petición sale a internet (onUnhandledFrame: "error").
const objects = new Map<string, { body: Uint8Array; contentType: string }>();
const keyOf = (request: Request) => decodeURIComponent(new URL(request.url).pathname.slice(1));

const server = setupServer(
  http.put(`${ORIGIN}/*`, async ({ request }) => {
    objects.set(keyOf(request), {
      body: new Uint8Array(await request.arrayBuffer()),
      contentType: request.headers.get("content-type") ?? "application/octet-stream",
    });
    return new HttpResponse(null, { status: 200, headers: { ETag: '"etag"' } });
  }),
  http.get(`${ORIGIN}/*`, ({ request }) => {
    const object = objects.get(keyOf(request));
    if (!object) {
      return new HttpResponse("<Error><Code>NoSuchKey</Code></Error>", {
        status: 404,
        headers: { "Content-Type": "application/xml" },
      });
    }
    return new HttpResponse(object.body, {
      status: 200,
      headers: { "Content-Type": object.contentType },
    });
  }),
  http.head(`${ORIGIN}/*`, ({ request }) => {
    const object = objects.get(keyOf(request));
    if (!object) {
      return new HttpResponse(null, { status: 404 });
    }
    return new HttpResponse(null, {
      status: 200,
      headers: {
        "Content-Type": object.contentType,
        "Content-Length": String(object.body.byteLength),
      },
    });
  }),
  http.delete(`${ORIGIN}/*`, ({ request }) => {
    objects.delete(keyOf(request));
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  objects.clear();
});
afterAll(() => server.close());

describe("createR2Storage", () => {
  const storage = createR2Storage(options);
  const body = new TextEncoder().encode("hola R2");

  it("sube, lee, consulta metadatos y borra un objeto", async () => {
    await storage.put("brokers/b1/foto 1.jpg", body, "image/jpeg");

    expect(new TextDecoder().decode(await storage.get("brokers/b1/foto 1.jpg"))).toBe("hola R2");
    expect(await storage.head("brokers/b1/foto 1.jpg")).toEqual({
      size: body.byteLength,
      contentType: "image/jpeg",
    });

    await storage.delete("brokers/b1/foto 1.jpg");

    expect(await storage.head("brokers/b1/foto 1.jpg")).toBeNull();
  });

  it("rechaza claves peligrosas antes de hablar con R2 (vacía, con .., //, \\ o controles)", async () => {
    for (const key of ["", "/abs", "a/../b", "brokers//x", "a\\b", "a\u0000b", "x".repeat(1025)]) {
      await expect(storage.delete(key), JSON.stringify(key)).rejects.toMatchObject({
        code: "STORAGE_ERROR",
      });
      await expect(storage.get(key)).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    }
  });

  it("list exige un prefijo con `/` final: uno vacío listaría todo el bucket", async () => {
    await expect(Promise.resolve().then(() => storage.list(""))).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
    await expect(Promise.resolve().then(() => storage.list("brokers/b1"))).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
    await expect(Promise.resolve().then(() => storage.list("brokers//"))).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
  });

  it("signedReadUrl valida la vida de la URL como la de subida", async () => {
    for (const ttl of [0, -1, Number.NaN, 8 * 24 * 3600]) {
      await expect(
        Promise.resolve().then(() => storage.signedReadUrl("a/b.jpg", ttl)),
      ).rejects.toMatchObject({
        code: "STORAGE_ERROR",
      });
    }
    await expect(storage.signedReadUrl("a/b.jpg", 600)).resolves.toContain("a/b.jpg");
  });

  it("head devuelve null si el objeto no existe", async () => {
    expect(await storage.head("no-existe.txt")).toBeNull();
  });

  it("get sobre un objeto inexistente lanza STORAGE_NOT_FOUND", async () => {
    await expect(storage.get("no-existe.txt")).rejects.toMatchObject({
      name: "AppError",
      code: "STORAGE_NOT_FOUND",
      retriable: false,
      details: { path: "no-existe.txt" },
    });
  });

  it("un 5xx es STORAGE_UNAVAILABLE y reintentable", async () => {
    server.use(http.head(`${ORIGIN}/*`, () => new HttpResponse(null, { status: 503 })));

    await expect(storage.head("x.txt")).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      retriable: true,
    });
  });

  it("un error de red es STORAGE_UNAVAILABLE y reintentable", async () => {
    server.use(http.put(`${ORIGIN}/*`, () => HttpResponse.error()));

    await expect(storage.put("x.txt", body, "text/plain")).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      retriable: true,
    });
  });

  it("un 403 (credenciales o permisos) es STORAGE_ERROR y no reintentable", async () => {
    server.use(
      http.delete(
        `${ORIGIN}/*`,
        () =>
          new HttpResponse("<Error><Code>AccessDenied</Code></Error>", {
            status: 403,
            headers: { "Content-Type": "application/xml" },
          }),
      ),
    );

    await expect(storage.delete("x.txt")).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      retriable: false,
      details: { status: 403 },
    });
  });

  it("delete es idempotente: borrar algo que no existe no falla", async () => {
    await expect(storage.delete("no-existe.txt")).resolves.toBeUndefined();
  });

  it("put sobrescribe un objeto existente", async () => {
    await storage.put("a.txt", body, "text/plain");
    await storage.put("a.txt", new TextEncoder().encode("otro"), "text/plain");

    expect(new TextDecoder().decode(await storage.get("a.txt"))).toBe("otro");
  });
});

/** Un archivo en trozos, como lo entrega un `createReadStream`. */
async function* chunksOf(data: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < data.byteLength; offset += size) {
    yield data.subarray(offset, offset + size);
  }
}

describe("putStream", () => {
  const storage = createR2Storage(options);
  // 200 KB con un patrón reconocible, en trozos de 64 KB.
  const data = Uint8Array.from({ length: 200 * 1024 }, (_, index) => index % 251);

  it("sube el contenido exacto con su Content-Type y Content-Length", async () => {
    const seen: Record<string, string | null>[] = [];
    server.use(
      http.put(`${ORIGIN}/*`, async ({ request }) => {
        seen.push({
          contentLength: request.headers.get("content-length"),
          contentType: request.headers.get("content-type"),
          // Sin el checksum por defecto del SDK: nada de `aws-chunked` ni CRC32 al final.
          contentEncoding: request.headers.get("content-encoding"),
          trailer: request.headers.get("x-amz-trailer"),
        });
        objects.set(keyOf(request), {
          body: new Uint8Array(await request.arrayBuffer()),
          contentType: request.headers.get("content-type") ?? "",
        });
        return new HttpResponse(null, { status: 200, headers: { ETag: '"etag"' } });
      }),
    );

    await storage.putStream(
      "brokers/b1/listings/l1/original/video.mp4",
      chunksOf(data, 64 * 1024),
      {
        contentType: "video/mp4",
        contentLength: data.byteLength,
      },
    );

    expect(seen).toEqual([
      {
        contentLength: String(data.byteLength),
        contentType: "video/mp4",
        contentEncoding: null,
        trailer: null,
      },
    ]);
    expect(await storage.get("brokers/b1/listings/l1/original/video.mp4")).toEqual(data);
  });

  describe("con sha256 (F1-T07b)", () => {
    const hex = createHash("sha256").update(data).digest("hex");

    it("manda ChecksumSHA256 en base64, con Content-Length y sin aws-chunked ni trailer", async () => {
      const seen: Record<string, string | null>[] = [];
      server.use(
        http.put(`${ORIGIN}/*`, async ({ request }) => {
          seen.push({
            checksum: request.headers.get("x-amz-checksum-sha256"),
            algorithm: request.headers.get("x-amz-sdk-checksum-algorithm"),
            contentLength: request.headers.get("content-length"),
            contentEncoding: request.headers.get("content-encoding"),
            transferEncoding: request.headers.get("transfer-encoding"),
            trailer: request.headers.get("x-amz-trailer"),
          });
          objects.set(keyOf(request), {
            body: new Uint8Array(await request.arrayBuffer()),
            contentType: request.headers.get("content-type") ?? "",
          });
          return new HttpResponse(null, { status: 200, headers: { ETag: '"etag"' } });
        }),
      );

      await storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
        contentType: "video/mp4",
        contentLength: data.byteLength,
        sha256: hex,
      });

      expect(seen).toEqual([
        {
          checksum: Buffer.from(hex, "hex").toString("base64"),
          algorithm: null,
          contentLength: String(data.byteLength),
          contentEncoding: null,
          transferEncoding: null,
          trailer: null,
        },
      ]);
      expect(await storage.get("x.mp4")).toEqual(data);
    });

    it("un sha256 en mayúsculas se acepta y da el mismo ChecksumSHA256", async () => {
      const checksums: (string | null)[] = [];
      server.use(
        http.put(`${ORIGIN}/*`, async ({ request }) => {
          checksums.push(request.headers.get("x-amz-checksum-sha256"));
          await request.arrayBuffer();
          return new HttpResponse(null, { status: 200, headers: { ETag: '"etag"' } });
        }),
      );

      await storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
        contentType: "video/mp4",
        contentLength: data.byteLength,
        sha256: hex.toUpperCase(),
      });

      expect(checksums).toEqual([Buffer.from(hex, "hex").toString("base64")]);
    });

    it("con sha256, un largo distinto sigue siendo STORAGE_CONTENT_MISMATCH por el largo", async () => {
      await expect(
        storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
          contentType: "video/mp4",
          contentLength: data.byteLength + 1,
          sha256: hex,
        }),
      ).rejects.toMatchObject({
        code: "STORAGE_CONTENT_MISMATCH",
        details: { expected: data.byteLength + 1, received: data.byteLength },
      });
      expect(objects.has("x.mp4")).toBe(false);
    });

    it("un BadDigest de R2 es STORAGE_CONTENT_MISMATCH, no reintentable", async () => {
      server.use(
        http.put(`${ORIGIN}/*`, async ({ request }) => {
          await request.arrayBuffer();
          return new HttpResponse(
            "<Error><Code>BadDigest</Code><Message>Provided checksum does not match the uploaded content</Message></Error>",
            { status: 400, headers: { "Content-Type": "application/xml" } },
          );
        }),
      );

      await expect(
        storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
          contentType: "video/mp4",
          contentLength: data.byteLength,
          sha256: hex,
        }),
      ).rejects.toMatchObject({ code: "STORAGE_CONTENT_MISMATCH", retriable: false });
    });

    it.each(["abc", "z".repeat(64), Buffer.from(hex, "hex").toString("base64")])(
      "un sha256 que no es hexadecimal de 64 caracteres (%s) es STORAGE_ERROR, sin subir nada",
      async (sha256) => {
        await expect(
          storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
            contentType: "video/mp4",
            contentLength: data.byteLength,
            sha256,
          }),
        ).rejects.toMatchObject({ code: "STORAGE_ERROR", retriable: false });
        expect(objects.has("x.mp4")).toBe(false);
      },
    );
  });

  // Comportamiento, no configuración: el SDK ya no reintenta un cuerpo que es stream, así que este
  // test pasa con o sin `maxAttempts: 1` (que es defensivo). Lo que fija es que hay un solo intento.
  it("un 5xx es STORAGE_UNAVAILABLE con un solo intento", async () => {
    let attempts = 0;
    server.use(
      http.put(`${ORIGIN}/*`, () => {
        attempts++;
        return new HttpResponse(null, { status: 503 });
      }),
    );

    await expect(
      storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
        contentType: "video/mp4",
        contentLength: data.byteLength,
      }),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", retriable: true });
    expect(attempts).toBe(1);
  });

  it("un corte de red es STORAGE_UNAVAILABLE y reintentable", async () => {
    server.use(http.put(`${ORIGIN}/*`, () => HttpResponse.error()));

    await expect(
      storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
        contentType: "video/mp4",
        contentLength: data.byteLength,
      }),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", retriable: true });
  });

  it.each([
    ["más", data.byteLength - 1],
    ["menos", data.byteLength + 1],
  ])(
    "un stream con %s bytes que contentLength es STORAGE_CONTENT_MISMATCH y no guarda nada",
    async (_, length) => {
      await expect(
        storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
          contentType: "video/mp4",
          contentLength: length,
        }),
      ).rejects.toMatchObject({
        code: "STORAGE_CONTENT_MISMATCH",
        retriable: false,
        details: { path: "x.mp4", expected: length, received: data.byteLength },
      });
      expect(objects.has("x.mp4")).toBe(false);
    },
  );

  it("un AppError del lector de origen pasa tal cual, con su código y si es reintentable", async () => {
    async function* vanished(): AsyncGenerator<Uint8Array> {
      yield data.subarray(0, 1024);
      throw new AppError("MEDIA_FILE_UNAVAILABLE", "El archivo ya no está", { retriable: true });
    }
    await expect(
      storage.putStream("x.mp4", vanished(), {
        contentType: "video/mp4",
        contentLength: data.byteLength,
      }),
    ).rejects.toMatchObject({ code: "MEDIA_FILE_UNAVAILABLE", retriable: true });
  });

  it.each([Number.NaN, -1, 1.5])(
    "un contentLength inválido (%s) es STORAGE_ERROR, sin subir nada",
    async (length) => {
      let requests = 0;
      server.use(
        http.put(`${ORIGIN}/*`, () => {
          requests++;
          return new HttpResponse(null, { status: 200 });
        }),
      );
      await expect(
        storage.putStream("x.mp4", chunksOf(data, 64 * 1024), {
          contentType: "video/mp4",
          contentLength: length,
        }),
      ).rejects.toMatchObject({ code: "STORAGE_ERROR", retriable: false });
      expect(requests).toBe(0);
    },
  );

  it("los demás métodos siguen reintentando (cliente aparte para los streams)", async () => {
    let attempts = 0;
    server.use(
      http.head(`${ORIGIN}/*`, () => {
        attempts++;
        return new HttpResponse(null, { status: 503 });
      }),
    );
    await expect(storage.head("x.txt")).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    expect(attempts).toBeGreaterThan(1);
  });
});

describe("getStream (F2-T03)", () => {
  const storage = createR2Storage(options);

  async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    return new Uint8Array(Buffer.concat(chunks));
  }

  it("lee el objeto completo, sin cambiar un byte", async () => {
    // msw entrega el cuerpo en un solo trozo; contra R2 llega en varios (`storage:check`).
    const data = Uint8Array.from({ length: 3 * 1024 * 1024 }, (_, index) => (index * 7) % 256);
    objects.set("videos/largo.mp4", { body: data, contentType: "video/mp4" });

    const read = await readAll(await storage.getStream("videos/largo.mp4"));
    expect(Buffer.from(read).equals(Buffer.from(data))).toBe(true);
  });

  it("un objeto vacío es un iterable vacío", async () => {
    objects.set("vacio.bin", { body: new Uint8Array(), contentType: "application/octet-stream" });
    expect((await readAll(await storage.getStream("vacio.bin"))).byteLength).toBe(0);
  });

  it("un objeto inexistente es STORAGE_NOT_FOUND al pedirlo", async () => {
    await expect(storage.getStream("no-existe.mp4")).rejects.toMatchObject({
      code: "STORAGE_NOT_FOUND",
      retriable: false,
      details: { path: "no-existe.mp4" },
    });
  });

  it("un 5xx es STORAGE_UNAVAILABLE y reintentable", async () => {
    server.use(http.get(`${ORIGIN}/*`, () => new HttpResponse(null, { status: 503 })));
    await expect(storage.getStream("x.mp4")).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      retriable: true,
    });
  });

  it("un corte de la conexión es STORAGE_UNAVAILABLE, al pedir o al leer", async () => {
    server.use(
      http.get(`${ORIGIN}/*`, () => {
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(new Uint8Array(64 * 1024).fill(1));
              return;
            }
            controller.error(new Error("socket hang up"));
          },
        });
        return new HttpResponse(body, {
          status: 200,
          headers: { "Content-Type": "video/mp4", "Content-Length": String(1024 * 1024) },
        });
      }),
    );
    // msw adelanta el corte a la respuesta; contra R2 puede llegar a mitad de la lectura.
    await expect(
      (async () => readAll(await storage.getStream("cortado.mp4")))(),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", retriable: true });
  });

  it("un error a mitad de la lectura sale como AppError, no como el error del socket", async () => {
    async function* cut(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2, 3]);
      throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    }
    const received: number[] = [];
    await expect(
      (async () => {
        for await (const chunk of readBody(cut(), "videos/cortado.mp4")) {
          received.push(...chunk);
        }
      })(),
    ).rejects.toMatchObject({
      name: "AppError",
      code: "STORAGE_UNAVAILABLE",
      retriable: true,
      details: { path: "videos/cortado.mp4" },
    });
    expect(received).toEqual([1, 2, 3]);
  });

  it("con la señal ya disparada no lee nada: STORAGE_UNAVAILABLE", async () => {
    objects.set("abortado.mp4", { body: new Uint8Array([1, 2, 3]), contentType: "video/mp4" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      storage.getStream("abortado.mp4", { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
  });
});

describe("streamFromBody: la conexión siempre se libera (F2-T03)", () => {
  /** Un cuerpo como el `Readable` del SDK: trozos y un `destroy` espiado. */
  function fakeBody(chunks: number[][], failAfter?: number) {
    const destroy = vi.fn();
    return {
      destroy,
      async *[Symbol.asyncIterator]() {
        for (const [index, chunk] of chunks.entries()) {
          if (index === failAfter) throw new Error("socket hang up");
          yield new Uint8Array(chunk);
        }
      },
    };
  }

  it("return() sin haber leído nada destruye el cuerpo y avisa una sola vez", async () => {
    const body = fakeBody([[1], [2]]);
    const onRelease = vi.fn();
    const iterator = streamFromBody(body, "v.mp4", onRelease)[Symbol.asyncIterator]();
    await iterator.return?.();
    await iterator.return?.();
    expect(body.destroy).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("dejar de iterar a mitad destruye el cuerpo", async () => {
    const body = fakeBody([[1], [2], [3]]);
    for await (const chunk of streamFromBody(body, "v.mp4")) {
      expect([...chunk]).toEqual([1]);
      break;
    }
    expect(body.destroy).toHaveBeenCalledTimes(1);
  });

  it("leer hasta el final lo libera, con el contenido completo", async () => {
    const body = fakeBody([[1, 2], [3]]);
    const onRelease = vi.fn();
    const read: number[] = [];
    for await (const chunk of streamFromBody(body, "v.mp4", onRelease)) read.push(...chunk);
    expect(read).toEqual([1, 2, 3]);
    expect(body.destroy).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("un error a mitad de la lectura lo libera y sale como STORAGE_UNAVAILABLE", async () => {
    const body = fakeBody([[1], [2]], 1);
    await expect(
      (async () => {
        for await (const _ of streamFromBody(body, "v.mp4")) {
          // sigue leyendo
        }
      })(),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", retriable: true });
    expect(body.destroy).toHaveBeenCalledTimes(1);
  });

  it("un cuerpo ausente es STORAGE_UNAVAILABLE, no un video de 0 bytes", () => {
    for (const body of [undefined, null, "texto"]) {
      expect(() => streamFromBody(body, "v.mp4")).toThrow(
        expect.objectContaining({ code: "STORAGE_UNAVAILABLE", retriable: true }),
      );
    }
  });
});

describe("signedReadUrl", () => {
  const storage = createR2Storage(options);

  it("usa el TTL configurado y firma el objeto del bucket en R2 (sin red)", async () => {
    const url = new URL(await storage.signedReadUrl("brokers/b1/foto.jpg"));

    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/brokers/b1/foto.jpg");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("respeta un TTL explícito y el TTL configurado distinto", async () => {
    const custom = createR2Storage({ ...options, signedUrlTtlSeconds: 900 });

    expect(
      new URL(await storage.signedReadUrl("a.jpg", 60)).searchParams.get("X-Amz-Expires"),
    ).toBe("60");
    expect(new URL(await custom.signedReadUrl("a.jpg")).searchParams.get("X-Amz-Expires")).toBe(
      "900",
    );
  });

  it("con downloadName firma Content-Disposition: attachment con el nombre saneado", async () => {
    const url = new URL(
      await storage.signedReadUrl("a.jpg", undefined, { downloadName: "agentsales-ab12-1.jpg" }),
    );

    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="agentsales-ab12-1.jpg"',
    );
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBeTruthy();
  });

  it("sanea el nombre: sin comillas, barras ni caracteres raros", async () => {
    const url = new URL(
      await storage.signedReadUrl("a.jpg", 60, { downloadName: '../ñ"x\\y\r\nz.png' }),
    );

    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="x_y_z.png"',
    );
  });

  it("sin downloadName la URL no pide attachment (vista previa)", async () => {
    const url = new URL(await storage.signedReadUrl("a.jpg"));

    expect(url.searchParams.has("response-content-disposition")).toBe(false);
  });

  it("no expone el secreto en la URL", async () => {
    const url = await storage.signedReadUrl("a.jpg");

    expect(url).not.toContain(options.secretAccessKey);
  });
});

describe("r2BucketOrigin (F8-T02)", () => {
  it("es el origen de las URLs prefirmadas (lo usa la CSP del panel)", async () => {
    const options = {
      accountId: "cuenta-de-prueba",
      accessKeyId: "fake-access-key",
      secretAccessKey: "fake-secret-access-key",
      bucket: "agentsales-media",
      signedUrlTtlSeconds: 60,
    };
    const url = await createR2Storage(options).signedReadUrl("listings/x/foto.jpg");

    expect(new URL(url).origin).toBe(r2BucketOrigin(options));
    expect(r2BucketOrigin(options)).toBe(
      "https://agentsales-media.cuenta-de-prueba.r2.cloudflarestorage.com",
    );
  });
});

describe("signedUploadUrl (F8-T03)", () => {
  const storage = createR2Storage(options);
  const content = new TextEncoder().encode("planilla de prueba");
  const sha256 = createHash("sha256").update(content).digest("hex");
  const base64 = createHash("sha256").update(content).digest("base64");

  it("firma un PUT con el tipo, el tamaño y el sha256 como cabeceras, por 1 h (sin red)", async () => {
    const upload = await storage.signedUploadUrl("imports/r1/xlsx/propiedades.xlsx", {
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      contentLength: content.byteLength,
      sha256: sha256.toUpperCase(),
      ttlSeconds: 3600,
    });
    const url = new URL(upload.url);

    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/imports/r1/xlsx/propiedades.xlsx");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toEqual(
      expect.arrayContaining(["content-length", "content-type", "host", "x-amz-checksum-sha256"]),
    );
    // El sha256 no va en la URL (R2 lo lee de la cabecera) ni se agrega un CRC32 del cuerpo vacío.
    expect([...url.searchParams.keys()].some((key) => /checksum/i.test(key))).toBe(false);
    expect(upload.url).not.toContain(options.secretAccessKey);
    expect(upload.headers).toEqual({
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "x-amz-checksum-sha256": base64,
    });
  });

  it("sin sha256 (el zip) firma solo el tipo y el tamaño", async () => {
    const upload = await storage.signedUploadUrl("imports/r1/media.zip", {
      contentType: "application/zip",
      contentLength: 4 * 1024 ** 3,
      ttlSeconds: 3600,
    });
    const signed = new URL(upload.url).searchParams.get("X-Amz-SignedHeaders")?.split(";");

    expect(signed).toEqual(expect.arrayContaining(["content-length", "content-type", "host"]));
    expect(signed).not.toContain("x-amz-checksum-sha256");
    expect(upload.headers).toEqual({ "content-type": "application/zip" });
  });

  it("el tamaño queda en la firma: otro largo da otra firma", async () => {
    const sign = (contentLength: number) =>
      storage
        .signedUploadUrl("imports/r1/media.zip", {
          contentType: "application/zip",
          contentLength,
          ttlSeconds: 60,
        })
        .then((upload) => new URL(upload.url).searchParams.get("X-Amz-Signature"));

    const [a, b] = await Promise.all([sign(10), sign(11)]);
    expect(a).not.toBe(b);
  });

  it("un largo, un sha256 o una vida inválidos son STORAGE_ERROR (un bug de quien llama)", async () => {
    const base = { contentType: "application/zip", contentLength: 1, ttlSeconds: 60 };
    for (const bad of [
      { ...base, contentLength: -1 },
      { ...base, contentLength: 1.5 },
      { ...base, sha256: "no-es-hex" },
      { ...base, ttlSeconds: 0 },
      { ...base, ttlSeconds: 8 * 24 * 60 * 60 },
    ]) {
      await expect(storage.signedUploadUrl("a", bad)).rejects.toMatchObject({
        code: "STORAGE_ERROR",
        retriable: false,
      });
    }
  });
});

describe("list (F8-T03)", () => {
  const storage = createR2Storage(options);

  /** Responde un ListObjectsV2 de a `pageSize` objetos, con su token. */
  function listing(keys: string[], pageSize: number) {
    const requests: URL[] = [];
    server.use(
      http.get(`${ORIGIN}/`, ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        const prefix = url.searchParams.get("prefix") ?? "";
        const matching = keys.filter((key) => key.startsWith(prefix));
        const start = Number(url.searchParams.get("continuation-token") ?? "0");
        const page = matching.slice(start, start + pageSize);
        const truncated = start + pageSize < matching.length;
        const contents = page
          .map(
            (key, index) =>
              `<Contents><Key>${key}</Key><Size>${index + 1}</Size><LastModified>2026-10-18T12:00:00.000Z</LastModified></Contents>`,
          )
          .join("");
        return new HttpResponse(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>test-bucket</Name><Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`,
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }),
    );
    return requests;
  }

  it("recorre todas las páginas y devuelve las rutas, tamaños y fechas en orden", async () => {
    const requests = listing(
      ["imports/r1/media/b.jpg", "imports/r1/media/a.jpg", "imports/r1/xlsx/p.xlsx", "otra/x"],
      2,
    );

    const objects = await storage.list("imports/r1/");

    expect(objects.map((object) => object.path)).toEqual([
      "imports/r1/media/a.jpg",
      "imports/r1/media/b.jpg",
      "imports/r1/xlsx/p.xlsx",
    ]);
    expect(objects[0]).toMatchObject({ lastModified: new Date("2026-10-18T12:00:00.000Z") });
    expect(requests).toHaveLength(2);
    expect(requests.map((url) => url.searchParams.get("prefix"))).toEqual([
      "imports/r1/",
      "imports/r1/",
    ]);
    expect(requests[1]?.searchParams.get("continuation-token")).toBe("2");
  });

  it("un prefijo sin objetos es una lista vacía", async () => {
    listing([], 10);

    expect(await storage.list("imports/nada/")).toEqual([]);
  });

  it("un 5xx es STORAGE_UNAVAILABLE y reintentable", async () => {
    server.use(http.get(`${ORIGIN}/`, () => new HttpResponse(null, { status: 503 })));

    await expect(storage.list("imports/")).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      retriable: true,
    });
  });
});
