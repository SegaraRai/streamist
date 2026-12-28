import { expect, it, vi } from "vite-plus/test";

import { openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

async function backups() {
  const { db, library } = await openLibrary();
  Object.assign(library.ctx.storage, { getCurrentBookmark: async () => "bookmark" });
  const kept = () =>
    db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'backup:%'").all().length;
  return { db, library, kept };
}

it("keeps a backup in the database only until it is read or given up", async () => {
  const { db, library, kept } = await backups();
  const read = await library.backup();
  expect(kept()).toBe(1);
  expect((await new Response(read.body).arrayBuffer()).byteLength).toBe(read.size);
  expect(kept()).toBe(0);

  const cancelled = await library.backup();
  await cancelled.body.cancel();
  expect(kept()).toBe(0);
  db.close();
});

it("replaces a backup that was never read to its end, and leaves it out of the next", async () => {
  const { db, library, kept } = await backups();
  const abandoned = await library.backup();
  const { body } = await library.backup();
  expect(kept()).toBe(1);
  await expect(new Response(abandoned.body).arrayBuffer()).rejects.toThrow("no such table");
  const text = await new Response(
    body.pipeThrough(new DecompressionStream("gzip") as ReadableWritablePair),
  ).text();
  expect(text).toContain('"name":"tracks"');
  expect(text).not.toContain("backup:");
  // Derived from the other tables.
  expect(text).toMatch(/"name":"library_texts","sql":[^\n]*"rows":\[\]/u);
  db.close();
});
