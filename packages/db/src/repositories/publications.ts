import {
  AppError,
  COST_COUNTED_STATUSES,
  CREDENTIALS_LOCK_TIMEOUT_MS,
  canTransition,
  checkPublicationProgress,
  checkRemoteState,
  DEFAULT_LANGUAGE,
  normalizeEventPayload,
  type Publication,
  type PublicationChanges,
  type PublicationEvent,
  type PublicationRepository,
  publicationEventSchema,
  publicationSchema,
  requirePublicationMode,
  subjectFieldsOf,
  subjectOfInput,
  TERMINAL_PUBLICATION_STATUSES,
  xSpendLimitReached,
} from "@agentsales/core";
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { SchemaDatabase } from "../client.js";
import { isUniqueViolation, sqlStateOf, withDbErrors } from "../errors.js";
import { platformAccounts, publicationEvents, publications } from "../schema.js";

type Row = typeof publications.$inferSelect;

/** Las activas (no terminales), como el único `publications_one_active_per_format`. */
const activeStatus = sql.raw(
  `"publications"."status" NOT IN (${TERMINAL_PUBLICATION_STATUSES.map((status) => `'${status}'`).join(", ")})`,
);
type EventRow = typeof publicationEvents.$inferSelect;
type Writer = Pick<SchemaDatabase, "insert">;

const ONE_ACTIVE_PER_FORMAT = "publications_one_active_per_format";
/** F9: una activa por post, cuenta, formato e idioma; da el mismo `PUBLICATION_CONFLICT`. */
const ONE_ACTIVE_PER_POST_FORMAT = "publications_one_active_per_post_format";
const ONE_RELIST_PER_PUBLICATION = "publications_relisted_from_unique";

/** Fila → entidad. Una fila que no calza (también un `progress` ajeno) es `PUBLICATION_ROW_INVALID`. */
function toPublication(row: Row): Publication {
  const parsed = publicationSchema.safeParse({
    id: row.id,
    // Exactamente uno de `listing_id` y `post_id` (ADR-0029); si no, la fila no valida.
    ...subjectFieldsOf(row),
    platformAccountId: row.platformAccountId,
    platform: row.platform,
    format: row.format,
    // Texto en la base: se valida con `LANGUAGES` al leer.
    language: row.language,
    contentId: row.contentId,
    mediaIds: row.mediaIds,
    status: row.status,
    scheduledAt: row.scheduledAt,
    publishedAt: row.publishedAt,
    externalId: row.externalId,
    externalUrl: row.externalUrl,
    attempts: row.attempts,
    lastError: row.lastError,
    dryRun: row.dryRun,
    progress: row.progress,
    remoteState: row.remoteState,
    listingSourceHash: row.listingSourceHash,
    relistedFrom: row.relistedFrom,
    // `numeric` llega como texto.
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  if (!parsed.success) {
    throw new AppError(
      "PUBLICATION_ROW_INVALID",
      `La publicación ${row.id} tiene datos inválidos`,
      {
        details: { id: row.id, issues: parsed.error.issues },
      },
    );
  }
  return parsed.data;
}

/**
 * Para los recorridos del sistema (lo programado, lo atascado, por estado): una fila que no calza
 * se salta en vez de tumbar todo el listado. Con `toPublication` una sola fila corrupta detendría
 * las publicaciones de todos los demás (revisión del 29-dic, M5). Las lecturas por id siguen
 * lanzando `PUBLICATION_ROW_INVALID`.
 */
function toPublications(rows: Row[]): Publication[] {
  const out: Publication[] = [];
  for (const row of rows) {
    try {
      out.push(toPublication(row));
    } catch (error) {
      if (!(error instanceof AppError && error.code === "PUBLICATION_ROW_INVALID")) throw error;
    }
  }
  return out;
}

function toEvent(row: EventRow): PublicationEvent {
  const parsed = publicationEventSchema.safeParse(row);
  if (!parsed.success) {
    throw new AppError(
      "PUBLICATION_EVENT_ROW_INVALID",
      `El evento ${row.id} tiene datos inválidos`,
      {
        details: { id: row.id, issues: parsed.error.issues },
      },
    );
  }
  return parsed.data;
}

const notPublishing = (id: string) =>
  new AppError("PUBLICATION_NOT_PUBLISHING", "La publicación ya no se está publicando", {
    details: { publicationId: id },
  });

/** SQLSTATE `55P03` (`lock_not_available`): venció el `lock_timeout` esperando la cuenta. */
const LOCK_NOT_AVAILABLE = "55P03";

const costLockTimeout = (id: string) =>
  new AppError(
    "ACCOUNT_LOCK_TIMEOUT",
    "Otro proceso está usando la cuenta: se reintenta en un momento",
    { retriable: true, details: { accountId: id } },
  );

/** `cost_usd` es `numeric(…, 4)`: se guarda con 4 decimales. */
const roundCostUsd = (value: number) => Math.round(value * 10_000) / 10_000;

/** El margen de redondeo al comparar con el tope: los montos van con 4 decimales. */
const COST_EPSILON_USD = 1e-9;

/**
 * El gasto de `live` de una cuenta desde `since` (`COST_COUNTED_STATUSES`, por `published_at` o,
 * sin ella, `updated_at`), sin contar `excludeId`.
 */
async function spentSince(
  db: Pick<SchemaDatabase, "select">,
  platformAccountId: string,
  since: Date,
  excludeId: string | undefined,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string | null>`sum(${publications.costUsd})` })
    .from(publications)
    .where(
      and(
        eq(publications.platformAccountId, platformAccountId),
        eq(publications.dryRun, false),
        sql`${publications.costUsd} IS NOT NULL`,
        inArray(publications.status, [...COST_COUNTED_STATUSES]),
        sql`coalesce(${publications.publishedAt}, ${publications.updatedAt}) >= ${since.toISOString()}::timestamptz`,
        excludeId === undefined ? undefined : ne(publications.id, excludeId),
      ),
    );
  return row?.total == null ? 0 : Number(row.total);
}

const notFound = (id: string) =>
  new AppError("PUBLICATION_NOT_FOUND", `No existe la publicación ${id}`, {
    details: { publicationId: id },
  });

const progressStale = (id: string) =>
  new AppError(
    "PUBLICATION_PROGRESS_STALE",
    "La publicación cambió: su progreso ya no es de ese intento",
    { details: { publicationId: id } },
  );

const rescheduleStale = (id: string) =>
  new AppError(
    "INVALID_TRANSITION",
    "La publicación ya no está programada a esa hora: recarga y vuelve a intentarlo",
    { details: { publicationId: id, from: "scheduled", to: "scheduled" } },
  );

/** Solo una publicación de Portal en la plataforma re-fija lo aprobado (ADR-0020). */
const canReplacePublishedSource = (platform: Row["platform"], from: Row["status"]) =>
  platform === "portal_inmobiliario" && (from === "published" || from === "paused");

const replaceNotAllowed = (id: string, from: Row["status"]) =>
  new AppError(
    "INVALID_TRANSITION",
    "Solo un aviso de Portal publicado o pausado se actualiza en la plataforma",
    { details: { publicationId: id, from } },
  );

const publicationStale = (id: string) =>
  new AppError("PUBLICATION_STALE", "La publicación cambió mientras tanto: recarga", {
    details: { publicationId: id },
  });

/** Columnas de una transición (lo mismo que aplica el doble en memoria). */
function columnsOf(
  publication: Pick<Row, "platform">,
  to: Row["status"],
  changes: PublicationChanges,
) {
  return {
    // La hora programada solo vive en `scheduled` (ADR-0018): al salir se borra.
    scheduledAt: to === "scheduled" ? (changes.scheduledAt ?? null) : null,
    ...(changes.dryRun === undefined ? {} : { dryRun: changes.dryRun }),
    ...(changes.incrementAttempts ? { attempts: sql`${publications.attempts} + 1` } : {}),
    ...(changes.externalId === undefined ? {} : { externalId: changes.externalId }),
    ...(changes.externalUrl === undefined ? {} : { externalUrl: changes.externalUrl }),
    ...(changes.publishedAt === undefined ? {} : { publishedAt: changes.publishedAt }),
    ...(changes.lastError === undefined ? {} : { lastError: changes.lastError }),
    ...(changes.progress === undefined
      ? {}
      : { progress: checkPublicationProgress(publication.platform, changes.progress) }),
    ...(changes.remoteState === undefined
      ? {}
      : { remoteState: checkRemoteState(changes.remoteState) }),
  };
}

/**
 * `PublicationRepository` sobre Drizzle (ADR-0014). Cada cambio de estado escribe la fila y su
 * evento en una transacción (dentro del candado del aviso es un savepoint) y es condicional.
 */
export function createPublicationRepository(db: SchemaDatabase): PublicationRepository {
  const insertEvent = async (
    writer: Writer,
    publicationId: string,
    values: Omit<typeof publicationEvents.$inferInsert, "publicationId">,
  ) => {
    // `clock_timestamp()` y no `now()`: dentro de una transacción `now()` es la misma hora para
    // todo, y la bitácora (y las dos publicaciones de un aviso) se ordenan por `created_at`.
    const [row] = await writer
      .insert(publicationEvents)
      .values({ ...values, publicationId, createdAt: sql`clock_timestamp()` })
      .returning();
    if (row === undefined) throw new Error("evento sin fila");
    return toEvent(row);
  };

  const findRow = (id: string) =>
    withDbErrors(async () => {
      const [row] = await db.select().from(publications).where(eq(publications.id, id));
      return row;
    });

  return {
    async create(input, event) {
      const payload = normalizeEventPayload(event.payload);
      const subject = subjectOfInput(input);
      const subjectDetails =
        subject.kind === "listing" ? { listingId: subject.id } : { postId: subject.id };
      try {
        return await withDbErrors(() =>
          db.transaction(async (tx) => {
            const [row] = await tx
              .insert(publications)
              .values({
                ...(subject.kind === "listing"
                  ? { listingId: subject.id }
                  : { postId: subject.id }),
                platformAccountId: input.platformAccountId,
                platform: input.platform,
                format: input.format,
                language: input.language ?? DEFAULT_LANGUAGE,
                contentId: input.contentId,
                mediaIds: [...input.mediaIds],
                // Vacío cuenta como sin versión: nunca se compara contra "".
                listingSourceHash: input.listingSourceHash || null,
                relistedFrom: input.relistedFrom ?? null,
                costUsd:
                  input.costUsd === undefined || input.costUsd === null
                    ? null
                    : String(input.costUsd),
                status: "approved",
                // El valor seguro: el modo de verdad se fija al pasar a `publishing`.
                dryRun: true,
                createdAt: sql`clock_timestamp()`,
                updatedAt: sql`clock_timestamp()`,
              })
              .returning();
            if (row === undefined) throw new Error("publicación sin fila");
            await insertEvent(tx, row.id, {
              type: "status_changed",
              fromStatus: null,
              toStatus: "approved",
              actor: event.actor,
              userId: event.userId ?? null,
              payload,
            });
            return toPublication(row);
          }),
        );
      } catch (error) {
        if (isUniqueViolation(error, ONE_ACTIVE_PER_FORMAT)) {
          throw new AppError(
            "PUBLICATION_CONFLICT",
            "Ya hay una publicación activa de ese aviso, cuenta y formato",
            { details: { ...subjectDetails, format: input.format } },
          );
        }
        if (isUniqueViolation(error, ONE_ACTIVE_PER_POST_FORMAT)) {
          throw new AppError(
            "PUBLICATION_CONFLICT",
            "Ya hay una publicación activa de ese post, cuenta, formato e idioma",
            {
              details: {
                ...subjectDetails,
                format: input.format,
                language: input.language ?? DEFAULT_LANGUAGE,
              },
            },
          );
        }
        if (isUniqueViolation(error, ONE_RELIST_PER_PUBLICATION)) {
          throw new AppError("PUBLICATION_CONFLICT", "Esa publicación ya se republicó", {
            details: { relistedFrom: input.relistedFrom },
          });
        }
        // Una FK (aviso o post, cuenta o texto) que no existe: un bug de quien llama.
        if (sqlStateOf(error) === "23503") {
          throw new AppError(
            "PUBLICATION_REFERENCE_INVALID",
            subject.kind === "listing"
              ? "El aviso, la cuenta o el texto de la publicación no existen"
              : "El post, la cuenta o el texto de la publicación no existen",
            { details: subjectDetails },
          );
        }
        throw error;
      }
    },

    async get(id) {
      const row = await findRow(id);
      return row === undefined ? null : toPublication(row);
    },

    listBySubject(subject) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publications)
          .where(
            subject.kind === "listing"
              ? eq(publications.listingId, subject.id)
              : eq(publications.postId, subject.id),
          )
          .orderBy(asc(publications.createdAt), asc(publications.id));
        return rows.map(toPublication);
      });
    },

    listByStatus(status) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publications)
          .where(eq(publications.status, status))
          .orderBy(asc(publications.createdAt), asc(publications.id));
        return toPublications(rows);
      });
    },

    listDue({ now, since, excludePlatforms, limit }) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publications)
          .where(
            and(
              eq(publications.status, "scheduled"),
              lte(publications.scheduledAt, now),
              gte(publications.scheduledAt, since),
              excludePlatforms.length === 0
                ? undefined
                : notInArray(publications.platform, [...excludePlatforms]),
            ),
          )
          .orderBy(asc(publications.scheduledAt), asc(publications.id))
          .limit(limit);
        return toPublications(rows);
      });
    },

    listStalePublishing({ before, excludePlatforms }) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publications)
          .where(
            and(
              eq(publications.status, "publishing"),
              lt(publications.updatedAt, before),
              excludePlatforms.length === 0
                ? undefined
                : notInArray(publications.platform, [...excludePlatforms]),
            ),
          )
          .orderBy(asc(publications.updatedAt), asc(publications.id));
        return toPublications(rows);
      });
    },

    listForTracking({ listingIds, postIds = [], since }) {
      if (listingIds.length === 0 && postIds.length === 0) return Promise.resolve([]);
      const ofSubjects = [
        ...(listingIds.length === 0 ? [] : [inArray(publications.listingId, [...listingIds])]),
        ...(postIds.length === 0 ? [] : [inArray(publications.postId, [...postIds])]),
      ];
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publications)
          .where(
            and(or(...ofSubjects), or(sql`${activeStatus}`, gte(publications.updatedAt, since))),
          )
          // Los avisos primero (en Postgres `NULL` va al final de un orden ascendente), después
          // los posts.
          .orderBy(
            asc(publications.listingId),
            asc(publications.postId),
            asc(publications.createdAt),
            asc(publications.id),
          );
        return rows.map(toPublication);
      });
    },

    async reschedule(id, { expectedAt, at, dryRun }, event) {
      const payload = normalizeEventPayload(event.payload);
      if ((await findRow(id)) === undefined) throw notFound(id);
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({ scheduledAt: at, dryRun, updatedAt: sql`clock_timestamp()` })
            .where(
              and(
                eq(publications.id, id),
                eq(publications.status, "scheduled"),
                eq(publications.scheduledAt, expectedAt),
              ),
            )
            .returning();
          if (updated === undefined) return undefined;
          await insertEvent(tx, id, {
            type: "schedule_changed",
            fromStatus: null,
            toStatus: null,
            actor: event.actor,
            userId: event.userId ?? null,
            payload,
          });
          return updated;
        }),
      );
      if (row === undefined) throw rescheduleStale(id);
      return toPublication(row);
    },

    async replacePublishedSource(id, guard, source, event) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      // Primero los datos y después el estado, como el doble en memoria.
      const payload = normalizeEventPayload(event.payload);
      const progress = checkPublicationProgress(current.platform, source.progress);
      // La única excepción a "lo aprobado no cambia" (ADR-0020): Portal, publicada o pausada.
      if (!canReplacePublishedSource(current.platform, guard.from)) {
        throw replaceNotAllowed(id, guard.from);
      }
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({
              contentId: source.contentId,
              listingSourceHash: source.listingSourceHash || null,
              progress,
              updatedAt: sql`clock_timestamp()`,
            })
            .where(and(eq(publications.id, id), eq(publications.status, guard.from)))
            .returning();
          if (updated === undefined) return undefined;
          await insertEvent(tx, id, {
            type: "manual_edit",
            fromStatus: null,
            toStatus: null,
            actor: event.actor,
            userId: event.userId ?? null,
            payload,
          });
          return updated;
        }),
      );
      if (row === undefined) throw publicationStale(id);
      return toPublication(row);
    },

    async setPublishedLink(id, link, event) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      const payload = normalizeEventPayload(event.payload);
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({
              externalId: link.externalId,
              externalUrl: link.externalUrl,
              updatedAt: sql`clock_timestamp()`,
            })
            .where(
              and(
                eq(publications.id, id),
                eq(publications.status, "published"),
                isNull(publications.externalId),
                isNull(publications.externalUrl),
              ),
            )
            .returning();
          if (updated === undefined) return undefined;
          await insertEvent(tx, id, {
            type: "manual_edit",
            fromStatus: null,
            toStatus: null,
            actor: event.actor,
            userId: event.userId ?? null,
            payload,
          });
          return updated;
        }),
      );
      if (row === undefined) throw publicationStale(id);
      return toPublication(row);
    },

    async removeMediaIds(id, guard, event) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      const payload = normalizeEventPayload(event.payload);
      const drop = new Set(guard.mediaIds);
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({
              mediaIds: current.mediaIds.filter((mediaId) => !drop.has(mediaId)),
              updatedAt: sql`clock_timestamp()`,
            })
            .where(
              and(
                eq(publications.id, id),
                // Se usa dentro del candado del post: los medios leídos no cambian entre medio.
                inArray(publications.status, [...guard.statuses]),
              ),
            )
            .returning();
          if (updated === undefined) return undefined;
          await insertEvent(tx, id, {
            type: "manual_edit",
            fromStatus: null,
            toStatus: null,
            actor: event.actor,
            userId: event.userId ?? null,
            payload,
          });
          return updated;
        }),
      );
      if (row === undefined) throw publicationStale(id);
      return toPublication(row);
    },

    async transition(id, { from, to, changes = {} }, event) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      const invalid = () =>
        new AppError("INVALID_TRANSITION", `Transición inválida de ${from} a ${to}`, {
          details: { publicationId: id, from, to },
        });
      // Primero los datos y después el estado, como el doble en memoria.
      const payload = normalizeEventPayload(event.payload);
      const columns = columnsOf(current, to, changes);
      requirePublicationMode(to, changes);
      if (!canTransition(from, to)) throw invalid();
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({ ...columns, status: to, updatedAt: sql`clock_timestamp()` })
            .where(and(eq(publications.id, id), eq(publications.status, from)))
            .returning();
          if (updated === undefined) return undefined;
          await insertEvent(tx, id, {
            type: "status_changed",
            fromStatus: from,
            toStatus: to,
            actor: event.actor,
            userId: event.userId ?? null,
            payload,
          });
          return updated;
        }),
      );
      if (row === undefined) throw invalid();
      return toPublication(row);
    },

    async saveProgress(id, progress) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      const checked = checkPublicationProgress(current.platform, progress);
      const [row] = await withDbErrors(() =>
        db
          .update(publications)
          .set({ progress: checked, updatedAt: sql`clock_timestamp()` })
          .where(and(eq(publications.id, id), eq(publications.status, "publishing")))
          .returning(),
      );
      if (row === undefined) {
        throw new AppError(
          "PUBLICATION_NOT_PUBLISHING",
          "La publicación ya no se está publicando",
          {
            details: { publicationId: id },
          },
        );
      }
      return toPublication(row);
    },

    async updateProgress(id, guard, progress) {
      const current = await findRow(id);
      if (current === undefined) throw notFound(id);
      const checked = checkPublicationProgress(current.platform, progress);
      const [row] = await withDbErrors(() =>
        db
          .update(publications)
          .set({ progress: checked, updatedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(publications.id, id),
              eq(publications.status, guard.from),
              eq(publications.attempts, guard.attempts),
            ),
          )
          .returning(),
      );
      if (row === undefined) throw progressStale(id);
      return toPublication(row);
    },

    async setRemoteState(id, remoteState, event) {
      // Primero los datos, como el doble en memoria.
      const checked = checkRemoteState(remoteState);
      const payload = event === undefined ? undefined : normalizeEventPayload(event.payload);
      const row = await withDbErrors(() =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(publications)
            .set({ remoteState: checked, updatedAt: sql`clock_timestamp()` })
            .where(eq(publications.id, id))
            .returning();
          if (updated === undefined) return undefined;
          if (event !== undefined) {
            await insertEvent(tx, id, {
              type: event.type,
              fromStatus: null,
              toStatus: null,
              actor: event.actor,
              userId: event.userId ?? null,
              payload,
            });
          }
          return updated;
        }),
      );
      if (row === undefined) throw notFound(id);
      return toPublication(row);
    },

    async addEvent(publicationId, event) {
      const payload = normalizeEventPayload(event.payload);
      if ((await findRow(publicationId)) === undefined) throw notFound(publicationId);
      return withDbErrors(() =>
        insertEvent(db, publicationId, {
          type: event.type,
          fromStatus: null,
          toStatus: null,
          actor: event.actor,
          userId: event.userId ?? null,
          payload,
        }),
      );
    },

    async setCostUsd(id, costUsd) {
      const [row] = await withDbErrors(() =>
        db
          .update(publications)
          .set({
            costUsd: costUsd === null ? null : roundCostUsd(costUsd).toFixed(4),
            updatedAt: sql`clock_timestamp()`,
          })
          .where(and(eq(publications.id, id), eq(publications.status, "publishing")))
          .returning(),
      );
      if (row === undefined) {
        if ((await findRow(id)) === undefined) throw notFound(id);
        throw notPublishing(id);
      }
      return toPublication(row);
    },

    sumCostUsdSince(platformAccountId, since, options = {}) {
      return withDbErrors(() =>
        spentSince(db, platformAccountId, since, options.excludePublicationId),
      );
    },

    async reserveCostUsd(id, platformAccountId, costUsd, { limitUsd, since }) {
      const amount = roundCostUsd(costUsd);
      try {
        return await withDbErrors(() =>
          db.transaction(async (tx) => {
            // Quien espera el candado se rinde a los 10 s, como el de credenciales (ADR-0015).
            await tx.execute(
              sql.raw(`SET LOCAL lock_timeout = '${CREDENTIALS_LOCK_TIMEOUT_MS}ms'`),
            );
            // 1. El candado por cuenta, primero: la fila de la cuenta con `FOR NO KEY UPDATE`, como
            //    `withCredentialsLock` (no choca con el `FOR KEY SHARE` de la FK de `publications`).
            //    Una sola sentencia `UPDATE … WHERE (SELECT sum…)` no basta en READ COMMITTED: dos
            //    a la vez verían la misma suma.
            await tx
              .select({ id: platformAccounts.id })
              .from(platformAccounts)
              .where(eq(platformAccounts.id, platformAccountId))
              .for("no key update");
            // 2. Después, en sentencias nuevas (otra foto en READ COMMITTED): ven lo que reservó
            //    quien tenía el candado antes.
            const [current] = await tx
              .select({
                accountId: publications.platformAccountId,
                status: publications.status,
              })
              .from(publications)
              .where(eq(publications.id, id));
            if (current === undefined) throw notFound(id);
            if (current.status !== "publishing") throw notPublishing(id);
            if (current.accountId !== platformAccountId) {
              throw new AppError("INTERNAL_ERROR", "La publicación no es de esa cuenta", {
                details: { publicationId: id },
              });
            }
            const spentUsd = await spentSince(tx, platformAccountId, since, id);
            if (spentUsd + amount > limitUsd + COST_EPSILON_USD) {
              throw xSpendLimitReached({
                spentUsd: roundCostUsd(spentUsd),
                costUsd: amount,
                limitUsd,
              });
            }
            const [row] = await tx
              .update(publications)
              .set({ costUsd: amount.toFixed(4), updatedAt: sql`clock_timestamp()` })
              .where(and(eq(publications.id, id), eq(publications.status, "publishing")))
              .returning();
            if (row === undefined) throw notPublishing(id);
            return toPublication(row);
          }),
        );
      } catch (error) {
        // `withDbErrors` lo deja como `DB_QUERY_FAILED`, con el código del driver en su `cause`.
        if (sqlStateOf(error) === LOCK_NOT_AVAILABLE) throw costLockTimeout(platformAccountId);
        throw error;
      }
    },

    countLiveAttemptsSince(platformAccountId, since) {
      return withDbErrors(async () => {
        const [row] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(publicationEvents)
          .innerJoin(publications, eq(publications.id, publicationEvents.publicationId))
          .where(
            and(
              eq(publications.platformAccountId, platformAccountId),
              eq(publicationEvents.type, "publish_attempt"),
              sql`${publicationEvents.payload}->>'mode' = 'live'`,
              gte(publicationEvents.createdAt, since),
            ),
          );
        return row?.count ?? 0;
      });
    },

    listEvents(publicationId) {
      return withDbErrors(async () => {
        const rows = await db
          .select()
          .from(publicationEvents)
          .where(eq(publicationEvents.publicationId, publicationId))
          .orderBy(asc(publicationEvents.createdAt), asc(publicationEvents.id));
        return rows.map(toEvent);
      });
    },
  };
}
