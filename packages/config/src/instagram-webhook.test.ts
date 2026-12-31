import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createIgsidHasher,
  createWebhookSignatureVerifier,
  verifyTokenMatches,
} from "./instagram-webhook.js";

// F13-T11 (ADR-0049): la firma del webhook de Instagram y el HMAC del IGSID.

const body = new TextEncoder().encode('{"object":"instagram","entry":[]}');
const sign = (secret: string) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("createWebhookSignatureVerifier", () => {
  const verify = createWebhookSignatureVerifier(["clave-ig", undefined, "clave-meta"]);
  it("acepta la firma de cualquiera de las dos claves", () => {
    expect(verify(body, sign("clave-ig"))).toBe(true);
    expect(verify(body, sign("clave-meta"))).toBe(true);
  });
  it("rechaza una firma mala, ausente o mal formada, y todo sin claves", () => {
    expect(verify(body, sign("otra"))).toBe(false);
    expect(verify(body, undefined)).toBe(false);
    expect(verify(body, "sha256=xyz")).toBe(false);
    expect(verify(new TextEncoder().encode("otro"), sign("clave-ig"))).toBe(false);
    expect(createWebhookSignatureVerifier([])(body, sign("clave-ig"))).toBe(false);
  });
});

describe("createIgsidHasher y verifyTokenMatches", () => {
  it("el hash es estable, depende de la clave y no muestra el IGSID", () => {
    const a = createIgsidHasher("k".repeat(32));
    const b = createIgsidHasher("j".repeat(32));
    expect(a("igsid-1")).toBe(a("igsid-1"));
    expect(a("igsid-1")).not.toBe(b("igsid-1"));
    expect(a("igsid-1")).not.toContain("igsid");
  });
  it("el token solo coincide si es el mismo y está configurado", () => {
    expect(verifyTokenMatches("t", "t")).toBe(true);
    expect(verifyTokenMatches("t", "u")).toBe(false);
    expect(verifyTokenMatches(undefined, "t")).toBe(false);
  });
});
