/**
 * Reintenta una operación del arranque si falla (la base puede estar despertando): hasta
 * `delaysMs.length + 1` intentos, esperando cada demora entre uno y otro. Si todos fallan, lanza
 * el último error. Revisión del 29-dic (M6): sin esto, una base lenta al arrancar dejaba sin
 * reencolar las publicaciones en curso hasta la vigilancia horaria.
 */
export async function retryWithDelays<T>(
  operation: () => Promise<T>,
  delaysMs: readonly number[],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const delay = delaysMs[attempt];
      if (delay === undefined) throw error;
      await sleep(delay);
    }
  }
}
