import { msg } from "@lingui/core/macro";
import { expect, it, vi } from "vite-plus/test";

import { LocalizedError } from "#lib/i18n.ts";

import { Task } from "./task.svelte.ts";

it("runs one action at a time", async () => {
  const task = new Task();
  const coming = Promise.withResolvers<void>();
  const first = task.run(() => coming.promise, msg`Could not save track`);
  expect(task.running).toBe(true);
  const second = vi.fn();
  expect(await task.run(second, msg`Could not save track`)).toBe(false);
  expect(second).not.toHaveBeenCalled();
  coming.resolve();
  expect(await first).toBe(true);
  expect(task.running).toBe(false);
});

it("records the error message from the last failed action", async () => {
  const task = new Task();
  const reason = msg`The lyrics are too long`;
  const failed = await task.run(
    () => {
      throw new LocalizedError(reason);
    },
    msg`Could not read the file`,
  );
  expect(failed).toBe(false);
  expect(task.error).toEqual(reason);
  expect(await task.run(() => {}, msg`Could not read the file`)).toBe(true);
  expect(task.error).toBeNull();
});
