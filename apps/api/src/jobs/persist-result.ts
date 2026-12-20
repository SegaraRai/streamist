import type { WorkflowStep } from "cloudflare:workers";

const ATTEMPTS = 8;

/** Retry only the write. Each call opens a fresh stub and checkpoints the jitter for replay. */
export async function persistResult(
  step: WorkflowStep,
  write: () => Promise<{ ok: true } | { ok: false; message: string }>,
) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const outcome = await step.do(
      "persist result " + String(attempt),
      { retries: { limit: 0, delay: "1 second" } },
      async () => {
        try {
          const result = await write();
          return result.ok ? { delay: 0, error: null } : { delay: 0, error: result.message };
        } catch (error) {
          if (attempt === ATTEMPTS - 1) {
            throw error;
          }
          return {
            delay: Math.floor(Math.min(120_000, 15_000 * 2 ** attempt) * (1 + Math.random())),
            error: null,
          };
        }
      },
    );
    if (outcome.error !== null) {
      throw new Error("Result rejected: " + outcome.error);
    }
    if (!outcome.delay) {
      return;
    }
    await step.sleep("defer result " + String(attempt), outcome.delay);
  }
}
