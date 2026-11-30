import { describe, expect, it } from "vitest";
import { GENERIC_ERROR_ADVICE, publicationErrorAdvice } from "./error-advice.js";

// Los códigos que un intento, el disparo o una operación pueden dejar en `last_error` (core y
// `packages/publishers`). Cada uno tiene su consejo, o cae a propósito en el genérico.
const WITH_ADVICE = [
  "ACCOUNT_NOT_CONNECTED",
  "IG_AUTH_INVALID",
  "ML_AUTH_INVALID",
  "IG_PERMISSION_DENIED",
  "ML_PERMISSION_DENIED",
  "CREDENTIALS_UNREADABLE",
  "CREDENTIALS_INVALID",
  "MERCADOLIBRE_NOT_CONFIGURED",
  "ML_APP_CREDENTIALS_INVALID",
  "IG_ACCOUNT_RESTRICTED",
  "IG_RATE_LIMITED",
  "IG_PUBLISH_LIMIT",
  "ML_RATE_LIMITED",
  "ML_NO_QUOTA",
  "MARKETPLACE_DAILY_LIMIT",
  "CONTENT_NOT_APPROVED",
  "CONTENT_HAS_ERRORS",
  "PUBLICATION_LISTING_CHANGED",
  "PUBLICATION_CONTENT_MISMATCH",
  "PUBLICATION_MEDIA_MISSING",
  "LISTING_NOT_READY",
  "LISTING_NOT_FOUND",
  "PORTAL_NOT_READY",
  "PORTAL_CATEGORY_NOT_FOUND",
  "PORTAL_LOCATION_NOT_FOUND",
  "ML_ITEM_REJECTED",
  "IG_MEDIA_REJECTED",
  "MARKETPLACE_NOT_READY",
  "MARKETPLACE_FIELD_MISSING",
  "MARKETPLACE_PHOTOS_MISSING",
  "MARKETPLACE_CURRENCY_UNSUPPORTED",
  "PORTAL_PETS_UNDECIDED",
  "PORTAL_TITLE_MISSING",
  "PORTAL_TITLE_TOO_LONG",
  "PORTAL_DESCRIPTION_TOO_LONG",
  "PORTAL_PRICE_INVALID",
  "PORTAL_CURRENCY_NOT_ALLOWED",
  "PORTAL_TYPE_UNSUPPORTED",
  "PORTAL_UNIT_NOT_ALLOWED",
  "PORTAL_ATTRIBUTE_UNSUPPORTED",
  "PORTAL_PICTURES_MISSING",
  "PORTAL_PICTURE_NOT_JPEG",
  "PORTAL_TOO_MANY_PICTURES",
  "ML_PICTURE_INVALID",
  "IG_MEDIA_NOT_READY",
  "MARKETPLACE_OPERATION_UNSUPPORTED",
  "MARKETPLACE_TYPE_UNSUPPORTED",
  "PUBLISH_INPUT_INVALID",
  "PUBLISH_MODE_MISMATCH",
  "PUBLISH_MODE_LOCKED",
  "MARKETPLACE_SESSION_EXPIRED",
  "MARKETPLACE_VERIFICATION_REQUIRED",
  "MARKETPLACE_FORM_CHANGED",
  "MARKETPLACE_UNAVAILABLE",
  "MARKETPLACE_FORM_OPEN",
  "MARKETPLACE_PROFILE_BUSY",
  "MARKETPLACE_NOT_PUBLISHED",
  "MARKETPLACE_BROWSER_NOT_INSTALLED",
  "UF_SOURCE_NOT_CONFIGURED",
  "UF_SOURCE_AUTH_INVALID",
  "UF_VALUE_MISSING",
  "UF_VALUE_SUSPICIOUS",
  "IG_PUBLISH_OUTCOME_UNKNOWN",
  "ML_PUBLISH_OUTCOME_UNKNOWN",
  "OUTCOME_UNKNOWN",
  "OUTCOME_RESOLVED_NOT_PUBLISHED",
  "MANUAL_NOT_PUBLISHED",
  "TOKEN_REFRESH_REJECTED",
  "TOKEN_REFRESH_NOT_CONFIGURED",
  "PUBLISHER_NOT_CONFIGURED",
  "INTERNAL_ERROR",
  // Pasajeros, por su sufijo.
  "IG_UNAVAILABLE",
  "ML_UNAVAILABLE",
  "UF_VALUE_UNAVAILABLE",
  "STORAGE_UNAVAILABLE",
  "DB_UNAVAILABLE",
  "IG_CONTAINER_TIMEOUT",
  "IG_ABORTED",
  "ML_ABORTED",
  "PUBLISH_ABORTED",
  "TOKEN_REFRESH_ABORTED",
  "IG_UNEXPECTED_RESPONSE",
  "ML_UNEXPECTED_RESPONSE",
  // F9-T19: Instagram también publica posts de marca; estos dos dejan de caer en el genérico.
  "IG_REQUEST_REJECTED",
  "IG_MEDIA_FETCH_FAILED",
];

// F9-T19: conectar una red y retirar un post. Los de cada publisher los recorre
// `packages/publishers/src/error-advice.test.ts` leyendo su código.
const F9_CONNECT_AND_RETIRE = [
  "INSTAGRAM_NOT_CONFIGURED",
  "LINKEDIN_NOT_CONFIGURED",
  "X_NOT_CONFIGURED",
  "TIKTOK_NOT_CONFIGURED",
  "OAUTH_DENIED",
  "OAUTH_STATE_INVALID",
  "OAUTH_CODE_MISSING",
  "DISCORD_WEBHOOK_URL_INVALID",
  "X_PERMISSION_MISSING",
  "X_SPEND_LIMIT_INVALID",
  "LINKEDIN_PERMISSION_DENIED",
  "LINKEDIN_APP_CREDENTIALS_INVALID",
  "TIKTOK_PERMISSION_DENIED",
  "TIKTOK_APP_CREDENTIALS_INVALID",
  "X_APP_CREDENTIALS_INVALID",
  "LINKEDIN_DELETE_UNSUPPORTED",
  "RETIRE_DELETE_UNSUPPORTED",
  // F9.5-T09 (D9).
  "TIKTOK_DELETE_UNSUPPORTED",
  // F9.8: conectar YouTube.
  "YOUTUBE_NOT_CONFIGURED",
  "YOUTUBE_PERMISSION_DENIED",
  "YOUTUBE_NO_CHANNEL",
  "YOUTUBE_AUTH_EXPIRED",
  "YOUTUBE_APP_CREDENTIALS_INVALID",
];

// Raros o de programación: el genérico basta (reintentar o descartar).
const GENERIC_ON_PURPOSE = [
  "ML_REQUEST_REJECTED",
  "STORAGE_NOT_FOUND",
  "PUBLICATION_PROGRESS_INVALID",
  "PUBLISH_RESULT_NOT_SAVED",
  "MARKETPLACE_BROWSER_FAILED",
  "MARKETPLACE_WINDOW_CLOSED",
  "PORTAL_CATALOG_STALE",
  "PORTAL_PROGRESS_UNUSABLE",
  "PUBLICATION_PROGRESS_STALE",
];

describe("publicationErrorAdvice", () => {
  it("el resultado dudoso de Instagram y Portal dice Salió / No salió, sin «descártala» (F9.5-T04a)", () => {
    for (const code of ["IG_PUBLISH_OUTCOME_UNKNOWN", "ML_PUBLISH_OUTCOME_UNKNOWN"]) {
      const advice = publicationErrorAdvice(code);
      expect(advice, code).toContain("«Salió»");
      expect(advice, code).toContain("«No salió»");
      expect(advice, code).toContain("publications resolve <id> --published --url-stdin");
      expect(advice, code).toContain("--not-published");
      expect(advice, code).not.toMatch(/descart/i);
    }
    // Portal: con varios avisos, cerrar los sobrantes va antes de decir que no salió.
    const portal = publicationErrorAdvice("ML_PUBLISH_OUTCOME_UNKNOWN");
    expect(portal).toContain("cierra a mano los que sobren");
    expect(portal.indexOf("cierra a mano")).toBeLessThan(portal.indexOf("«No salió»"));
    expect(portal).toContain("MLC");
  });

  it.each(WITH_ADVICE)("%s tiene un consejo propio, en una frase", (code) => {
    const advice = publicationErrorAdvice(code);
    expect(advice).not.toBe(GENERIC_ERROR_ADVICE);
    expect(advice.length).toBeGreaterThan(10);
    expect(advice.endsWith(".")).toBe(true);
  });

  it.each(F9_CONNECT_AND_RETIRE)("%s (F9) dice qué hacer", (code) => {
    const advice = publicationErrorAdvice(code);
    expect(advice).not.toBe(GENERIC_ERROR_ADVICE);
    expect(advice.endsWith(".")).toBe(true);
  });

  it.each(GENERIC_ON_PURPOSE)("%s cae a propósito en el genérico", (code) => {
    expect(publicationErrorAdvice(code)).toBe(GENERIC_ERROR_ADVICE);
  });

  it("TIKTOK_DELETE_UNSUPPORTED dice que se borra a mano en la app y se retira sin --delete (D9)", () => {
    const advice = publicationErrorAdvice("TIKTOK_DELETE_UNSUPPORTED");
    expect(advice).toContain("a mano en la app de TikTok");
    expect(advice).toContain("publications retire <id> (sin --delete)");
  });

  it("un código desconocido da el genérico", () => {
    expect(publicationErrorAdvice("ALGO_NUEVO")).toBe(GENERIC_ERROR_ADVICE);
  });
});
