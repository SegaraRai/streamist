import { msg } from "@lingui/core/macro";
import { EDIT_CONFLICT } from "@streamist/core/primitives";
import { expect, it, vi } from "vite-plus/test";

import { ApiRequestError } from "#lib/api.ts";

import { SyncedDraft } from "./synced-draft.svelte.ts";

function open() {
  const saved = $state({ text: "one", version: 1 });
  const draft = new SyncedDraft(
    () => saved.text,
    () => saved.version,
  );
  /** Saves on another device. */
  const elsewhere = (text: string) => {
    saved.text = text;
    saved.version += 1;
  };
  return { saved, draft, elsewhere };
}

it("follows the saved value until it is edited, and again after the edit was undone", () => {
  const { draft, elsewhere } = open();
  elsewhere("two");
  expect(draft.value).toBe("two");

  draft.value = "mine";
  draft.value = "two";
  expect(draft.changed).toBe(false);
  elsewhere("three");
  expect(draft.value).toBe("three");
  expect(draft.outdated).toBe(false);
});

it("keeps an edit when something else is saved, until it is reset", () => {
  const { draft, elsewhere } = open();
  draft.value = "mine";
  expect(draft.outdated).toBe(false);
  elsewhere("two");
  expect(draft.value).toBe("mine");
  expect(draft.outdated).toBe(true);

  // Editing on does not turn what was saved elsewhere into what the edit is based on.
  draft.value = "mine too";
  expect(draft.outdated).toBe(true);

  draft.reset();
  expect(draft.value).toBe("two");
  expect(draft.changed).toBe(false);
});

it("saves with the version that was edited, or the latest one with the same value", async () => {
  const { draft, elsewhere } = open();
  const versions: number[] = [];
  const write = async (_value: string, version: number) => {
    versions.push(version);
    throw new Error("offline");
  };
  draft.value = "mine";
  elsewhere("one");
  await expect(draft.save(write)).rejects.toThrow("offline");
  elsewhere("two");
  await expect(draft.save(write)).rejects.toThrow("offline");
  expect(versions).toEqual([2, 1]);
  expect(draft.value).toBe("mine");
});

it("follows the saved value again once it is saved, unless it was edited meanwhile", async () => {
  const { draft, elsewhere } = open();
  draft.value = "mine";
  await draft.save(async (value) => elsewhere(value));
  elsewhere("two");
  expect(draft.value).toBe("two");

  draft.value = "mine";
  await draft.save(async (value) => {
    draft.value = "more";
    elsewhere(value);
  });
  expect(draft.value).toBe("more");
  expect(draft.changed).toBe(true);
});

it("reads what was saved elsewhere when the server refuses the edit", async () => {
  const { draft, elsewhere } = open();
  draft.value = "mine";
  const refused = new ApiRequestError(409, msg`The operation failed`, EDIT_CONFLICT);
  const reload = vi.fn(async () => elsewhere("two"));
  await expect(draft.save(() => Promise.reject(refused), reload)).rejects.toBe(refused);
  expect(reload).toHaveBeenCalledOnce();
  expect(draft.value).toBe("mine");
  expect(draft.outdated).toBe(true);
});
