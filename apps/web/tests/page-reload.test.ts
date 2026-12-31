import { afterEach, expect, it, vi } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";
import { AppState } from "#lib/state.svelte.ts";
import { EditDraft } from "#lib/ui/edit-draft.svelte.ts";
import type { FileUpload } from "#lib/upload/file-uploads.svelte.ts";

// Mocked because its style modules are not resolved in cached test runs.
vi.mock("#lib/playback/full-player.ts", () => ({
  WIDE_PLAYER_QUERY: "",
}));

afterEach(() => {
  vi.restoreAllMocks();
});

function open() {
  const app = new AppState(
    new ClientContext({
      account: null,
      profile: null,
      prefix: "",
    }),
  );
  app.online = true;
  return app;
}

it("may load the page again while nothing happens in it, and the server can be reached", () => {
  const app = open();
  expect(app.canReload).toBe(true);
  app.online = false;
  expect(app.reloadBlocker).toBe("offline");
  expect(app.canReload).toBe(false);
});

it("does not stop what this page plays, unlike what another device plays", () => {
  const app = open();
  vi.spyOn(app.player, "playing", "get").mockReturnValue(true);
  expect(app.canReload).toBe(false);
  // Reloading is still up to the user.
  expect(app.reloadBlocker).toBeNull();
  vi.spyOn(app.player.hub, "connection", "get").mockReturnValue("connected");
  expect(app.canReload).toBe(true);
});

it("does not discard an edit", () => {
  const app = open();
  const draft = new EditDraft(app.unsaved, () => "Name");
  draft.filled();
  expect(app.canReload).toBe(true);
  vi.spyOn(draft, "changed", "get").mockReturnValue(true);
  expect(app.reloadBlocker).toBe("editing");
  expect(app.canReload).toBe(false);
});

it("does not interrupt uploads, nor forget files that can be tried again", async () => {
  const app = open();
  let finish = () => {};
  const upload = app.imports.uploading(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  expect(app.reloadBlocker).toBe("uploading");
  finish();
  await upload;
  expect(app.canReload).toBe(true);

  const file = (values: Partial<FileUpload>) => values as FileUpload;
  // The server converts these without the page, or has them for another try.
  app.files.entries = [
    file({ status: "done" }),
    file({ status: "processing", jobId: "job" }),
    file({ status: "failed", retryable: true, jobId: "job" }),
    file({ status: "failed", retryable: false, jobId: null }),
  ];
  expect(app.canReload).toBe(true);
  app.files.entries = [file({ status: "failed", retryable: true, jobId: null })];
  expect(app.reloadBlocker).toBe("unsent");
});
