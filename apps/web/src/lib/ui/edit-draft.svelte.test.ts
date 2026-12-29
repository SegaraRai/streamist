import { expect, it, vi } from "vite-plus/test";

import { EditDraft, UnsavedChanges } from "./edit-draft.svelte.ts";

/** A form with one field, in a dialog that behaves like the browser's. */
function open() {
  const form = $state({ title: "" });
  const unsaved = new UnsavedChanges();
  const draft = new EditDraft(unsaved, () => [form.title]);
  const dialog = Object.assign(new EventTarget(), {
    close: vi.fn(() => dialog.dispatchEvent(new Event("close"))),
    requestClose() {
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) {
        dialog.close();
      }
    },
  });
  const detach = draft.guard(dialog as unknown as HTMLDialogElement);
  form.title = "Saved";
  draft.filled();
  return {
    form,
    unsaved,
    draft,
    dialog,
    detach,
  };
}

it("closes a form without changes, or with changes that were undone, without asking", () => {
  const { form, unsaved, draft, dialog } = open();
  form.title = "Edited";
  expect(unsaved.draft).toBe(draft);
  form.title = "Saved";
  expect(unsaved.draft).toBeUndefined();
  dialog.requestClose();
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(unsaved.asked).toBeNull();
});

it("keeps a changed form open until the user discards the changes", () => {
  const { form, unsaved, dialog } = open();
  form.title = "Edited";
  dialog.requestClose();
  expect(dialog.close).not.toHaveBeenCalled();
  unsaved.asked!();
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(unsaved.draft).toBeUndefined();
});

it("compares with the latest values that the form was filled with", () => {
  const { form, unsaved, draft } = open();
  form.title = "Newer";
  draft.filled();
  expect(unsaved.draft).toBeUndefined();
  form.title = "Saved";
  expect(unsaved.draft).toBe(draft);
});

it("forgets the form once its dialog closes after saving, or is gone", () => {
  for (const end of ["close", "detach"] as const) {
    const { form, unsaved, dialog, detach } = open();
    form.title = "Edited";
    if (end === "close") {
      dialog.close();
    } else {
      detach!();
    }
    expect(unsaved.draft).toBeUndefined();
    expect(unsaved.asked).toBeNull();
  }
});
