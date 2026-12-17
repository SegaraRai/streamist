import type { Env, TransformQueueMessage } from "../env.ts";

/** A queue accepts at most this many messages in one batch. */
const BATCH_MESSAGES = 100;
/** And 256 KB in total, of which each message's own metadata takes about 100 bytes. */
const BATCH_BYTES = 240_000;
const MESSAGE_OVERHEAD = 200;

/** Queues transform commands, in as many batches as the queue's limits take. */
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
