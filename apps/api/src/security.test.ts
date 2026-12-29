import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "./auth.js";
import {
  csrfGuard,
  hostGuard,
  internetAccess,
  jsonBodyLimit,
  localAccess,
  originGuard,
} from "./security.js";

// Revisión del 29-dic: las guardias de Host, CSRF y Origin no tenían pruebas propias.

const PANEL = "https://panel.example.cl";
const app = new Hono();
app.use("*", hostGuard(internetAccess(PANEL).allowedHosts));
app.use("*", csrfGuard([PANEL]));
app.use("*", originGuard([PANEL]));
app.all("*", (c) => c.json({ ok: true }));

const call = (path: string, init: RequestInit = {}, host = "panel.example.cl") =>
  app.request(`https://${host}${path}`, init);

describe("hostGuard", () => {
  it("rechaza un Host ajeno (DNS rebinding) y deja pasar solo el de PUBLIC_URL", async () => {
    expect((await call("/brokers", {}, "evil.example.com")).status).toBe(403);
    expect((await call("/brokers")).status).toBe(200);
  });

  it("solo las rutas de salud, y solo con GET o HEAD, pasan con otro Host", async () => {
    expect((await call("/health", {}, "10.0.0.5:8787")).status).toBe(200);
    expect((await call("/health/live", {}, "10.0.0.5:8787")).status).toBe(200);
    expect((await call("/health", { method: "POST" }, "10.0.0.5:8787")).status).toBe(403);
    expect((await call("/brokers", {}, "10.0.0.5:8787")).status).toBe(403);
  });

  it("local: acepta localhost y 127.0.0.1 en los puertos de la API y del panel", () => {
    expect(localAccess(8787, 5173).allowedHosts).toEqual(
      expect.arrayContaining(["127.0.0.1:8787", "localhost:5173"]),
    );
  });
});

describe("originGuard", () => {
  const post = (headers: Record<string, string>, path = "/brokers") =>
    call(path, { method: "POST", headers });

  it("rechaza una escritura con el Origin de otro sitio", async () => {
    const res = await post({ origin: "https://evil.example.com" });
    expect(res.status).toBe(403);
  });

  it("rechaza una escritura con la cookie de sesión y sin Origin", async () => {
    const res = await post({ cookie: `${SESSION_COOKIE}=abc` });
    expect(res.status).toBe(403);
  });

  it("acepta la escritura con el Origin del panel", async () => {
    expect((await post({ origin: PANEL, cookie: `${SESSION_COOKIE}=abc` })).status).toBe(200);
  });

  it("la CLI (Bearer, sin Origin ni cookie) pasa", async () => {
    expect((await post({ authorization: "Bearer token" })).status).toBe(200);
  });

  it("las lecturas no piden Origin", async () => {
    expect((await call("/brokers", { headers: { cookie: `${SESSION_COOKIE}=abc` } })).status).toBe(
      200,
    );
  });

  it("los webhooks y /meta/ (servidor a servidor) pasan sin Origin; el resto de rutas no", async () => {
    const cookie = { cookie: `${SESSION_COOKIE}=abc` };
    expect((await post(cookie, "/webhooks/manychat/x")).status).toBe(200);
    expect((await post(cookie, "/meta/deauthorize")).status).toBe(200);
    expect((await post(cookie, "/api-falsa/webhooks/x")).status).toBe(403);
  });
});

describe("csrfGuard", () => {
  it("rechaza un formulario cross-site (multipart y text/plain) con Origin ajeno", async () => {
    for (const type of [
      "multipart/form-data; boundary=x",
      "text/plain",
      "application/x-www-form-urlencoded",
    ]) {
      const res = await call("/brokers", {
        method: "POST",
        headers: { "content-type": type, origin: "https://evil.example.com" },
        body: "a=b",
      });
      expect(res.status).toBe(403);
    }
  });

  it("deja pasar el formulario del propio panel", async () => {
    const res = await call("/brokers", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: PANEL },
      body: "a=b",
    });
    expect(res.status).toBe(200);
  });
});

describe("jsonBodyLimit", () => {
  const limited = new Hono();
  limited.use("*", jsonBodyLimit(1024));
  limited.post("*", async (c) => c.json({ bytes: (await c.req.text()).length }));
  const send = (type: string, body: string) =>
    limited.request("https://x.cl/auth/login", {
      method: "POST",
      headers: { "content-type": type },
      body,
    });

  it("corta un JSON más grande que el tope con 413, sin leerlo entero", async () => {
    const res = await send("application/json", JSON.stringify({ a: "x".repeat(5000) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "REQUEST_TOO_LARGE" } });
  });

  it("deja pasar un JSON chico", async () => {
    expect((await send("application/json", '{"a":1}')).status).toBe(200);
  });

  it("no toca lo que no es JSON (los multipart tienen su propio tope)", async () => {
    expect((await send("multipart/form-data; boundary=x", "x".repeat(5000))).status).toBe(200);
  });
});
