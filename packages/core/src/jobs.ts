import { z } from "zod";

/**
 * Contrato de los jobs (ADR-0005), compartido por quien encola (API, scripts) y el worker: una sola
 * fuente para los nombres y los datos. Los datos llevan solo ids, nunca secretos ni estado; el
 * handler recarga el estado desde la base. Los demás jobs de ADR-0005 se agregan en su fase.
 */
export const JOB_NAMES = [
  "system.ping",
  "import.run",
  "content.prepare",
  "publication.publish",
  "publication.sync",
  "tokens.refresh",
  "marketplace.profile",
  "publication.due",
  "publications.watch",
  "db.backup",
  "post.draft",
  "post.media",
  "content.plan",
  "post.image",
  "brand.propose",
  "ig.event",
  "ig.poll",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Tope del trabajo simulado de `system.ping`: solo sirve para probar el apagado del worker. */
export const MAX_PING_DELAY_MS = 10_000;

export const JOB_PAYLOADS = {
  /** Job de prueba (`pnpm worker:ping`). */
  "system.ping": z.object({
    message: z.string().max(200).optional(),
    delayMs: z.number().int().min(0).max(MAX_PING_DELAY_MS).optional(),
  }),
  /** Una carga de propiedades (spec F1 §4.6): el run guarda la entrada; el job lleva su id. */
  "import.run": z.object({ importRunId: z.uuid() }),
  /** Una corrida de contenido (spec F2 §4.4): la corrida guarda lo pedido; el job lleva su id. */
  "content.prepare": z.object({ contentRunId: z.uuid() }),
  /** Un intento de publicación (spec F3 §4.4): la publicación guarda lo aprobado y el modo. */
  "publication.publish": z.object({ publicationId: z.uuid() }),
  /**
   * Leer el estado de una publicación de Portal en Mercado Libre y ajustarlo (spec F4 §4.9): lo
   * encolan las operaciones si la respuesta se perdió (F4-T17), el worker después de publicar y al
   * arrancar (T18) y la API a pedido (T19). La cola y su política las define el worker (T18).
   */
  "publication.sync": z.object({ publicationId: z.uuid() }),
  /**
   * El refresco de los tokens de las cuentas conectadas (spec F3 §4.6): lo encola el worker al
   * arrancar y su cron diario. Sin datos: el lote lee las cuentas de la base.
   */
  "tokens.refresh": z.object({}),
  /**
   * El perfil del navegador de Marketplace de un corredor (spec F5 §4.2 y §4.11, ADR-0017): `login`
   * abre la ventana para que el operador inicie sesión y conecta la cuenta (`label` es el nombre
   * que verá; `requestedAt`, cuándo se pidió); `forget` cierra sus ventanas y borra la carpeta. Los
   * dos por la misma cola, exclusiva por corredor: nunca se cruzan.
   */
  "marketplace.profile": z.discriminatedUnion("action", [
    z.object({
      brokerId: z.uuid(),
      action: z.literal("login"),
      label: z.string().trim().min(1).max(80).optional(),
      requestedAt: z.iso.datetime(),
    }),
    z.object({ brokerId: z.uuid(), action: z.literal("forget") }),
  ]),
  /**
   * El disparo de las programadas (spec F6 §4.4, ADR-0018): su cron de cada minuto y una vuelta al
   * arrancar el worker. Sin datos: lee de la base las que vencieron.
   */
  "publication.due": z.object({}),
  /**
   * La vigilancia periódica (spec F6 §4.6): el sync de Portal en vivo y el reencolado de las
   * `publishing` atascadas. Sin datos.
   */
  "publications.watch": z.object({}),
  /**
   * El respaldo local de la base (spec F6 §4.11): su cron diario y una vuelta al arrancar si el
   * último tiene más de 20 h. Sin datos.
   */
  "db.backup": z.object({}),
  /**
   * Los textos de un post (spec F9 §4.9, ADR-0030): la corrida de textos del post guarda lo pedido;
   * el job lleva su id. Lo encolan `requestContentRun` con un post y el worker al arrancar
   * (`requeueQueuedPostRuns`); lo atiende `draftPost` (F9-T11). Nunca va por `content.prepare`,
   * que es de avisos.
   */
  "post.draft": z.object({ contentRunId: z.uuid() }),
  /**
   * Las variantes de los medios de un post (spec F9 §4.5, F9-T10): lo encola `…/uploads/complete`.
   * Lee de la base los originales del post y arma solo lo que falta (`processPostMedia`).
   */
  "post.media": z.object({ postId: z.uuid() }),
  /**
   * Un plan de ideas de la IA (spec F9 §4.9, ADR-0030): el plan guarda lo pedido; el job lleva su
   * id. Lo encolan `requestPlanRun` y el worker al arrancar (`requeueQueuedPlanRuns`); lo atiende
   * `runPlan` (F9-T20).
   */
  "content.plan": z.object({ planRunId: z.uuid() }),
  /**
   * Conseguir imágenes para un post (F9.5-T25, ADR-0038): tarjetas, biblioteca o IA. El pedido
   * (`post_image_runs`) guarda lo elegido; el job lleva su id. Lo encola `requestPostImage`; lo
   * atiende `runPostImage`.
   */
  "post.image": z.object({ postImageRunId: z.uuid() }),
  /**
   * «Actualizar desde un texto largo» (spec F9.7 B2, ADR-0043): la corrida guarda el texto; el job
   * lleva su id. Lo encola `requestKnowledgeProposals`; lo atiende `runKnowledgeProposals`.
   */
  "brand.propose": z.object({ knowledgeRunId: z.uuid() }),
  /**
   * Un evento de Instagram guardado (spec F13 §7.4.1, ADR-0049): lo encolan el webhook y
   * `ig simulate`; lo atiende `handleInstagramEvent`. Lleva solo el id de la fila de `ig_messages`.
   */
  "ig.event": z.object({ messageId: z.uuid() }),
  /**
   * La consulta de respaldo (D8): su cron de cada 2 minutos lee comentarios y conversaciones de las
   * cuentas con respuestas encendidas y retoma los eventos que quedaron sin procesar. Sin datos.
   */
  "ig.poll": z.object({}),
} as const satisfies Record<JobName, z.ZodType>;

export type JobPayload<N extends JobName> = z.infer<(typeof JOB_PAYLOADS)[N]>;
