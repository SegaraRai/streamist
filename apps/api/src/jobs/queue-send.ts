import type { Env, TransformQueueMessage } from "../env.ts";

/** Maximum messages allowed in a single Cloudflare Queue batch. */
const BATCH_MESSAGES = 100;
/** Conservative batch byte ceiling (256 KB queue limit minus ~100 bytes metadata per message). */
const BATCH_BYTES = 240_000;
const MESSAGE_OVERHEAD = 200;

/** Enqueues transform commands, splitting them into batches within Cloudflare Queue limits. */
export async function sendTransforms(
  env: Pick<Env, "TRANSFORM_QUEUE">,
  commands: readonly TransformQueueMessage[],
): Promise<void> {
  const encoder = new TextEncoder();
  let batch: { body: TransformQueueMessage }[] = [];
  let bytes = 0;
  for (const body of commands) {
    const size = encoder.encode(JSON.stringify(body)).byteLength + MESSAGE_OVERHEAD;
    if (batch.length > 0 && (batch.length === BATCH_MESSAGES || bytes + size > BATCH_BYTES)) {
      await env.TRANSFORM_QUEUE.sendBatch(batch);
      batch = [];
      bytes = 0;
    }
    batch.push({ body });
    bytes += size;
  }
  if (batch.length > 0) {
    await env.TRANSFORM_QUEUE.sendBatch(batch);
  }
}
