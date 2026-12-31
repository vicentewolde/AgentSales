import {
  type AbortSignalLike,
  type HandleInstagramDeps,
  handleInstagramEvent,
  isAppError,
  type PollInstagramDeps,
  pollInstagramReplies,
} from "@agentsales/core";
import { defineJob, type Job, type JobSchedule, type QueuePolicy } from "./define.js";

// Las respuestas en Instagram (spec F13 §7.4.1, T12, ADR-0049): `ig.event` procesa un evento que
// guardó el webhook o `ig simulate`; `ig.poll` es la consulta de respaldo de cada 2 minutos (D8).
// Los dos terminan en `handleInstagramEvent`. El log lleva solo ids, conteos y códigos: nunca el
// texto, el usuario ni el IGSID.

/**
 * `ig.event`: sin reintentos que puedan mandar dos veces (lo que sale se anota antes de llamar a
 * Meta y un reintento que lo encuentra a medio camino lo deja `outcome_unknown`). Dos reintentos
 * para un corte de la base o de la IA antes de mandar.
 */
export const IG_EVENT_QUEUE: QueuePolicy = {
  policy: "standard",
  retryLimit: 2,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 5 * 60,
};

/** `ig.poll`: exclusiva con clave fija (una vuelta a la vez), sin reintentos (la próxima lo es). */
export const IG_POLL_QUEUE: QueuePolicy = {
  policy: "exclusive",
  retryLimit: 0,
  retryDelay: 0,
  retryBackoff: false,
  expireInSeconds: 5 * 60,
};

export const IG_POLL_KEY = "ig.poll";

/** Cada 2 minutos (D25). Cuando funcionen los webhooks, cada 15 (D8). */
export const IG_POLL_SCHEDULE: JobSchedule<"ig.poll"> = {
  cron: "*/2 * * * *",
  tz: "America/Santiago",
  data: {},
  singletonKey: IG_POLL_KEY,
};

const codeOf = (error: unknown) => (isAppError(error) ? error.code : "INTERNAL_ERROR");

export type IgEventJobDeps = { shared: HandleInstagramDeps; signal: AbortSignalLike };
export type IgPollJobDeps = { shared: PollInstagramDeps; signal: AbortSignalLike };

export function igEventJob(deps: IgEventJobDeps): Job {
  return defineJob({
    name: "ig.event",
    queue: IG_EVENT_QUEUE,
    errorLogFields: (error) => ({ code: codeOf(error) }),
    handler: async ({ messageId }, { logger }) => {
      const result = await handleInstagramEvent(deps.shared, messageId, { signal: deps.signal });
      logger.info({ messageId, ...result }, "evento de Instagram procesado");
    },
  });
}

export function igPollJob(deps: IgPollJobDeps): Job {
  return defineJob({
    name: "ig.poll",
    queue: IG_POLL_QUEUE,
    pollingSeconds: 30,
    schedule: IG_POLL_SCHEDULE,
    errorLogFields: (error) => ({ code: codeOf(error) }),
    handler: async (_data, { logger }) => {
      const result = await pollInstagramReplies(deps.shared, { signal: deps.signal });
      // Una vuelta sin cuentas ni novedades no escribe en el log (corre cada 2 minutos).
      if (
        result.created > 0 ||
        result.handled > 0 ||
        result.failed.length > 0 ||
        result.erased > 0
      ) {
        logger.info(result, "consulta de Instagram");
      }
    },
  });
}
