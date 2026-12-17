import { expect, it } from "vite-plus/test";

import type { Env, TransformQueueMessage } from "../env.ts";
import { sendTransforms } from "./queue-send.ts";

async function batchesOf(commands: readonly { itemId: string }[]): Promise<string[][]> {
  const batches: string[][] = [];
  const env = {
    TRANSFORM_QUEUE: {
      sendBatch: async (messages: { body: TransformQueueMessage }[]) => {
        expect(JSON.stringify(messages).length).toBeLessThan(256_000);
        batches.push(messages.map(({ body }) => body.itemId));
      },
    },
  } as unknown as Env;
  await sendTransforms(env, commands as TransformQueueMessage[]);
  return batches;
}

it("sends small commands a hundred at a time", async () => {
  const commands = Array.from({ length: 201 }, (_, i) => ({ itemId: String(i) }));
  const batches = await batchesOf(commands);
  expect(batches.map((batch) => batch.length)).toEqual([100, 100, 1]);
  expect(batches.flat()).toEqual(commands.map(({ itemId }) => itemId));
});

it("splits large commands by size", async () => {
  const padding = "x".repeat(50_000);
  const commands = Array.from({ length: 9 }, (_, i) => ({ itemId: String(i), padding }));
  expect((await batchesOf(commands)).map((batch) => batch.length)).toEqual([4, 4, 1]);
});

it("sends nothing without commands", async () => {
  expect(await batchesOf([])).toEqual([]);
});
