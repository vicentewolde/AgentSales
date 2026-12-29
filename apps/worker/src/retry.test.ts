import { describe, expect, it } from "vitest";
import { retryWithDelays } from "./retry.js";

describe("retryWithDelays", () => {
  it("devuelve el resultado al primer intento sin esperar", async () => {
    const waited: number[] = [];
    expect(
      await retryWithDelays(
        async () => 7,
        [10, 20],
        async (ms) => void waited.push(ms),
      ),
    ).toBe(7);
    expect(waited).toEqual([]);
  });

  it("reintenta con las demoras dadas y termina cuando funciona", async () => {
    let calls = 0;
    const waited: number[] = [];
    const result = await retryWithDelays(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("base dormida");
        return "ok";
      },
      [10, 20],
      async (ms) => void waited.push(ms),
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(waited).toEqual([10, 20]);
  });

  it("si todos los intentos fallan, lanza el último error", async () => {
    let calls = 0;
    await expect(
      retryWithDelays(
        async () => {
          calls += 1;
          throw new Error(`falla ${calls}`);
        },
        [1, 1],
        async () => {},
      ),
    ).rejects.toThrow("falla 3");
  });
});
