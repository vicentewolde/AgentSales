import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveKey, KEY_PURPOSES } from "./crypto.js";

// Lo criptográfico de las respuestas en Instagram (F13 etapa 2, ADR-0049): la firma del webhook y
// el HMAC del IGSID. Vive aquí porque usa `node:crypto`, que core no toca.

/**
 * Verifica `X-Hub-Signature-256: sha256=<hex>` sobre el cuerpo **crudo** con cada clave que puede
 * firmar (la de la app de Instagram y la de la app de Meta: cuál firma es NO VERIFICADO, prueba R0
 * de `instagram-mensajes.md` §8). Compara en tiempo constante contra todas, sin cortar en la
 * primera. Sin claves, o con la cabecera ausente o mal formada, `false`.
 */
export function createWebhookSignatureVerifier(
  secrets: readonly (string | undefined)[],
): (rawBody: Uint8Array, header: string | undefined) => boolean {
  const keys = secrets.filter((secret): secret is string => (secret ?? "") !== "");
  return (rawBody, header) => {
    if (keys.length === 0 || header === undefined) return false;
    const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
    if (match?.[1] === undefined) return false;
    const presented = Buffer.from(match[1], "hex");
    let valid = false;
    for (const key of keys) {
      const expected = createHmac("sha256", key).update(rawBody).digest();
      if (timingSafeEqual(expected, presented)) valid = true;
    }
    return valid;
  };
}

/**
 * El HMAC-SHA256 de un IGSID con una clave derivada de `APP_ENCRYPTION_KEY` (propósito `igsid`):
 * para buscar una conversación sin guardar el id en claro. Sin la clave no se revierte.
 */
export function createIgsidHasher(appKey: string): (igsid: string) => string {
  const key = deriveKey(appKey, KEY_PURPOSES.igsid);
  return (igsid) => createHmac("sha256", key).update(igsid, "utf8").digest("hex");
}

/** Compara el «Verify Token» de Meta con el configurado, en tiempo constante. Sin token, `false`. */
export function verifyTokenMatches(
  expected: string | undefined,
  presented: string | undefined,
): boolean {
  if (expected === undefined || expected === "" || presented === undefined) return false;
  const a = createHmac("sha256", "verify").update(expected).digest();
  const b = createHmac("sha256", "verify").update(presented).digest();
  return timingSafeEqual(a, b);
}
