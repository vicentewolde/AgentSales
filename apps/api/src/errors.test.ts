import { AppError } from "@agentsales/core";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createErrorHandler, httpStatusFor } from "./errors.js";
import { silentLogger } from "./testing/index.js";

describe("httpStatusFor", () => {
  it.each([
    ["INVALID_TRANSITION", 409],
    // F7 (spec §4.7): el tope de IA, la clave o el saldo de Anthropic, y su rechazo.
    ["LLM_BUDGET_EXCEEDED", 409],
    ["LLM_NOT_CONFIGURED", 503],
    ["LLM_ACCOUNT_LIMIT", 503],
    ["LLM_REQUEST_REJECTED", 502],
    // F9-T12: la IA no entregó los textos en el formato pedido (un fallo del modelo, no un 400).
    ["LLM_OUTPUT_INVALID", 502],
    ["LLM_RATE_LIMITED", 429],
    // F9-T20: aceptar o descartar algo que no es una idea; un plan pedido fuera de rango.
    ["POST_NOT_IDEA", 409],
    ["PLAN_RUN_CONFLICT", 409],
    ["PLAN_RUN_INVALID", 400],
    ["PLAN_RUN_NOT_FOUND", 404],
    ["RATE_LIMITED", 429],
    // Al conectar una cuenta (F3-T13).
    ["IG_AUTH_INVALID", 400],
    ["IG_PERMISSION_DENIED", 400],
    ["IG_REQUEST_REJECTED", 400],
    ["IG_UNEXPECTED_RESPONSE", 502],
    ["IG_UNAVAILABLE", 503],
    ["IG_RATE_LIMITED", 429],
    ["OAUTH_STATE_INVALID", 400],
    ["ACCOUNT_NOT_FOUND", 404],
    // Al refrescar a pedido (F3-T14).
    ["ACCOUNT_NOT_CONNECTED", 409],
    ["ACCOUNT_REFRESH_UNSUPPORTED", 409],
    // Al refrescar Mercado Libre a pedido (F4-T08): el candado ocupado se reintenta en un momento,
    // y unas credenciales guardadas sin `refresh_token` son un fallo del servidor.
    ["ACCOUNT_LOCK_TIMEOUT", 503],
    ["CREDENTIALS_INVALID", 500],
    // Aprobar y publicar (F3-T15).
    ["CONTENT_HAS_ERRORS", 409],
    ["CONTENT_NOT_READY", 409],
    ["CONTENT_NOT_APPROVED", 409],
    ["PUBLICATION_IN_PROGRESS", 409],
    ["PUBLICATION_CONFLICT", 409],
    ["NOTHING_TO_PUBLISH", 409],
    ["REMOVAL_NOT_CONFIRMED", 409],
    ["PUBLISH_MODE_LOCKED", 409],
    ["PORTAL_NOT_READY", 409],
    ["RETIRE_NOT_SUPPORTED", 409],
    // Portal en la API (F4-T19): publicar, pausar, reactivar, cerrar y el sync.
    ["PORTAL_CATEGORY_NOT_FOUND", 409],
    ["PORTAL_LOCATION_NOT_FOUND", 409],
    ["PUBLICATION_LISTING_CHANGED", 409],
    ["OPERATION_NOT_SUPPORTED", 409],
    ["PUBLISH_MODE_MISMATCH", 409],
    ["CLOSE_NOT_CONFIRMED", 409],
    ["PORTAL_PROGRESS_UNUSABLE", 409],
    ["PUBLICATION_NOT_PUBLISHED", 409],
    ["PUBLICATION_SYNC_STALE", 409],
    ["ML_ITEM_REJECTED", 409],
    ["ML_CONFLICT", 409],
    ["PUBLISHER_NOT_CONFIGURED", 503],
    ["ML_ABORTED", 503],
    // F9-T14: conectar Discord sin llegar a conectar o cortado.
    ["DISCORD_UNREACHABLE", 503],
    ["DISCORD_ABORTED", 503],
    ["DISCORD_WEBHOOK_NOT_FOUND", 400],
    ["DISCORD_UNEXPECTED_RESPONSE", 502],
    // F9-T15: LinkedIn al conectar y cambiar el modo.
    ["LINKEDIN_AUTH_INVALID", 400],
    ["LINKEDIN_PERMISSION_DENIED", 400],
    ["LINKEDIN_UNEXPECTED_RESPONSE", 502],
    ["LINKEDIN_NOT_CONFIGURED", 503],
    ["LINKEDIN_APP_CREDENTIALS_INVALID", 503],
    ["LINKEDIN_UNREACHABLE", 503],
    ["LINKEDIN_UNAVAILABLE", 503],
    ["LINKEDIN_RATE_LIMITED", 429],
    ["ACCOUNT_MODE_NOT_SUPPORTED", 409],
    ["ACCOUNT_PRIVACY_NOT_SUPPORTED", 409],
    ["YOUTUBE_AUTH_EXPIRED", 400],
    ["YOUTUBE_NO_CHANNEL", 400],
    ["YOUTUBE_UNEXPECTED_RESPONSE", 502],
    ["YOUTUBE_NOT_CONFIGURED", 503],
    ["YOUTUBE_QUOTA_EXCEEDED", 503],
    ["ML_UNAVAILABLE", 503],
    ["ML_RATE_LIMITED", 429],
    ["PUBLICATION_REMOTE_STATE_INVALID", 500],
    ["PUBLICATION_NOT_FOUND", 404],
    ["QUEUE_UNAVAILABLE", 503],
    ["PUBLICATION_EVENT_INVALID", 500],
    ["PUBLICATION_REFERENCE_INVALID", 500],
    // F9-T04: referencias de posts, planes, subidas y perfiles, y un post en un camino de avisos.
    ["POST_REFERENCE_INVALID", 500],
    ["POST_UPLOAD_REFERENCE_INVALID", 500],
    ["PLAN_RUN_REFERENCE_INVALID", 500],
    ["EDITORIAL_PROFILE_REFERENCE_INVALID", 500],
    ["MEDIA_SUBJECT_INVALID", 500],
    ["SUBJECT_NOT_LISTING", 500],
    ["LOCK_SUBJECT_MISMATCH", 500],
    ["POST_NOT_FOUND", 404],
    ["PUBLICATION_PROGRESS_INVALID", 500],
    ["CREDENTIALS_UNREADABLE", 500],
    ["LISTING_NOT_READY", 409],
    ["CONTENT_EDITED", 409],
    ["CONTENT_NOT_CURRENT", 409],
    ["CONTENT_RUN_ACTIVE", 409],
    ["CONTENT_LOCKED", 409],
    ["PUBLICATION_PENDING", 409],
    ["CONTENT_RUN_CONFLICT", 500],
    ["CONTENT_HASHTAGS_INVALID", 400],
    ["CONTENT_TITLE_INVALID", 400],
    ["CONTENT_RUN_NOT_FOUND", 404],
    ["REQUEST_TOO_LARGE", 413],
    ["JOB_PAYLOAD_INVALID", 500],
    ["IMPORT_RUN_INVALID", 500],
    ["LISTING_ROW_INVALID", 500],
    ["BROKER_ROW_INVALID", 500],
    ["REQUEST_INVALID", 400],
    ["QUEUE_UNAVAILABLE", 503],
    ["STORAGE_NOT_FOUND", 404],
    ["LISTING_NOT_FOUND", 404],
    ["IMPORT_INVALID_ROW", 400],
    ["INVALID_INPUT", 400],
    ["PUBLISH_RATE_LIMITED", 429],
    ["STORAGE_UNAVAILABLE", 503],
    ["STORAGE_ERROR", 500],
    ["SEED_FAILED", 500],
    ["ALGO_NUEVO", 500],
    // Marketplace (F5-T08, spec F5 §4.10).
    ["MARKETPLACE_NOT_READY", 409],
    ["MARKETPLACE_DAILY_LIMIT", 409],
    ["MARKETPLACE_FORM_OPEN", 409],
    ["MANUAL_CONFIRM_PENDING", 409],
    // La propiedad manda (F6-T08).
    ["LISTING_ACTION_NOT_CONFIRMED", 409],
    ["LISTING_HAS_LIVE_PUBLICATIONS", 409],
    // F6-T10 (spec F6 §4.13).
    ["SCHEDULE_TOO_SOON", 400],
    ["SCHEDULE_TOO_FAR", 400],
    ["SCHEDULE_AT_INVALID", 400],
    ["SCHEDULE_BATCH_INVALID", 400],
    ["CLOSE_REASON_REQUIRED", 400],
    ["PUBLICATION_SCHEDULE_REQUIRED", 500],
    ["PUBLICATION_STALE", 409],
    ["PORTAL_UPDATE_NEEDS_RELIST", 409],
    ["PORTAL_NOTHING_TO_UPDATE", 409],
    ["RELIST_NOT_ALLOWED", 409],
    ["UPDATE_NOT_CONFIRMED", 409],
    ["RELIST_NOT_CONFIRMED", 409],
    ["BACKUP_TOOL_NOT_INSTALLED", 503],
    ["BACKUP_FAILED", 500],
    ["BACKUP_IN_PROGRESS", 503],
    ["BACKUP_ABORTED", 503],
    ["PUBLICATION_ALREADY_CONFIRMED", 409],
    ["DISCONNECT_NOT_CONFIRMED", 409],
    ["MARKETPLACE_PROFILE_ACTION_PENDING", 409],
    ["MARKETPLACE_URL_INVALID", 400],
    ["MARKETPLACE_URL_REQUIRED", 400],
    // F9-T06: el resultado dudoso, el enlace de una publicación a mano y la app de X o TikTok.
    ["OUTCOME_UNKNOWN_PENDING", 409],
    // F9.5-T04a: el aviso de Portal ya es de otra publicación.
    ["PORTAL_ITEM_IN_USE", 409],
    // F9-T11: una marca sin redes para el post; revisar un texto de post sin el perfil (cableado).
    ["POST_NO_PLATFORMS", 409],
    ["POST_REVIEW_UNAVAILABLE", 500],
    ["PUBLISHED_URL_REQUIRED", 400],
    ["PUBLISHED_URL_INVALID", 400],
    ["TOKEN_REFRESH_NOT_CONFIGURED", 503],
    ["MARKETPLACE_PROFILE_BUSY", 503],
    // Errores de programación: por su sufijo caerían en 503 o 400.
    ["ACCESS_TOKEN_UNAVAILABLE", 500],
    ["ACCOUNT_CREDENTIALS_REQUIRED", 500],
    ["ACCOUNT_CREDENTIALS_NOT_ALLOWED", 500],
    ["MARKETPLACE_PROFILE_PATH_INVALID", 500],
    ["MARKETPLACE_SESSION_ID_INVALID", 500],
    // Los del navegador solo viajan en `last_error`; si llegaran, son del servidor.
    ["MARKETPLACE_SESSION_EXPIRED", 500],
    ["MARKETPLACE_FORM_CHANGED", 500],
    ["MARKETPLACE_NOT_PUBLISHED", 500],
    // La UF (solo en `last_error`): sin token o rechazado, sin el valor de hoy (503); un valor
    // ilegible o fuera de rango es del Banco Central (502); sin red, 503.
    ["UF_SOURCE_NOT_CONFIGURED", 503],
    ["UF_SOURCE_AUTH_INVALID", 503],
    ["UF_VALUE_MISSING", 503],
    ["UF_VALUE_UNAVAILABLE", 503],
    ["UF_UNEXPECTED_RESPONSE", 502],
    ["UF_VALUE_INVALID", 502],
    ["UF_VALUE_SUSPICIOUS", 502],
  ])("%s → %i", (code, status) => {
    expect(httpStatusFor(code)).toBe(status);
  });
});

describe("createErrorHandler · lo que sale de details (seguimiento de ADR-0011)", () => {
  const PUBLICATION_ID = "7f1c2a4e-9b3d-4f6a-8c2e-1d5b9a7e3f10";
  const issue = { code: "MARKETPLACE_FIELD_MISSING", field: "banos", message: "Falta baños" };

  /** Una app que lanza el error dado y responde el cuerpo de error. */
  const bodyOf = async (error: AppError) => {
    const app = new Hono().get("/", () => {
      throw error;
    });
    app.onError(createErrorHandler(silentLogger));
    return (await (await app.request("/")).json()) as { error: Record<string, unknown> };
  };

  it("issues en MARKETPLACE_NOT_READY y publicationId en MANUAL_CONFIRM_PENDING y MARKETPLACE_FORM_OPEN", async () => {
    expect(
      (
        await bodyOf(
          new AppError("MARKETPLACE_NOT_READY", "falta", { details: { issues: [issue] } }),
        )
      ).error,
    ).toEqual({ code: "MARKETPLACE_NOT_READY", message: "falta", issues: [issue] });
    for (const code of [
      "MANUAL_CONFIRM_PENDING",
      "MARKETPLACE_FORM_OPEN",
      "OUTCOME_UNKNOWN_PENDING",
    ]) {
      expect(
        (await bodyOf(new AppError(code, "espera", { details: { publicationId: PUBLICATION_ID } })))
          .error,
      ).toEqual({ code, message: "espera", publicationId: PUBLICATION_ID });
    }
  });

  it("descarta lo que no calza y no deja salir nada más de details", async () => {
    const cases: AppError[] = [
      // Un id que no es uuid, o issues mal formados.
      new AppError("MANUAL_CONFIRM_PENDING", "m", { details: { publicationId: "no-uuid" } }),
      new AppError("MARKETPLACE_NOT_READY", "m", { details: { issues: [{ code: 1 }] } }),
      // publicationId e issues en códigos que no los llevan.
      new AppError("MARKETPLACE_DAILY_LIMIT", "m", {
        details: { limit: 3, publicationId: PUBLICATION_ID, issues: [issue] },
      }),
      new AppError("INVALID_TRANSITION", "m", { details: { publicationId: PUBLICATION_ID } }),
    ];
    for (const error of cases) {
      expect((await bodyOf(error)).error, error.code).toEqual({ code: error.code, message: "m" });
    }
  });
});
