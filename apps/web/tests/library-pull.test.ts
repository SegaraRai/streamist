import { beforeEach, expect, it, vi } from "vite-plus/test";

import { pullChanges } from "#lib/api.ts";
import { ClientContext } from "#lib/client-context.svelte.ts";

type Entity = { key: string };

const entities = new Map<string, Entity>();
let state: { revision: number } | undefined;

vi.mock("$app/env", async (original) => ({ ...(await original<object>()), browser: true }));
vi.mock("#lib/offline/db.ts", () => ({
  databaseFor: () => ({
    transaction: async (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
    entities: {
      clear: async () => {
        entities.clear();
      },
      bulkDelete: async (keys: string[]) => {
        keys.forEach((key) => entities.delete(key));
      },
      bulkPut: async (records: Entity[]) => {
        records.forEach((record) => entities.set(record.key, record));
      },
    },
    state: {
      get: async () => state,
      put: async (next: { revision: number }) => {
        state = next;
      },
    },
  }),
}));

const client = new ClientContext({
  account: null,
  profile: null,
  prefix: "",
});
const tagId = (revision: number) => `019fb612-839d-7704-b54e-e95567e5380${String(revision)}`;
const now = "2026-12-24T00:00:00.000Z";
const tag = (revision: number) => ({
  entityType: "tag",
  id: tagId(revision),
  name: `Tag ${String(revision)}`,
  revision,
  createdAt: now,
  updatedAt: now,
});

/** Stubs a sync server at `latest` where each revision adds one tag; runs `meanwhile` before each response. */
function serve(latest: number, meanwhile: () => void = () => {}): number[] {
  const asked: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const after = Number(new URL(url, "https://test.example").searchParams.get("after"));
      asked.push(after);
      meanwhile();
      const added = Array.from({ length: latest - after }, (_, index) => tag(after + index + 1));
      return Response.json({
        ok: true,
        data: {
          mode: "delta",
          entities: added,
          deleted: [],
          revision: latest,
          changed: added.length > 0,
        },
      });
    }),
  );
  return asked;
}

const save = (revision: number) => {
  entities.clear();
  for (let each = 1; each <= revision; each += 1) {
    entities.set(`tag:${tagId(each)}`, { key: `tag:${tagId(each)}` });
  }
  state = { revision };
};

beforeEach(() => {
  vi.unstubAllGlobals();
  save(5);
});

it("applies delta changes newer than the stored library revision", async () => {
  const asked = serve(7);
  await expect(pullChanges(client, "user")).resolves.toBe(true);
  expect(asked).toEqual([5]);
  expect(entities.size).toBe(7);
  expect(state?.revision).toBe(7);
  await expect(pullChanges(client, "user")).resolves.toBe(false);
});

it("re-fetches missing revisions if an older snapshot is saved while a sync request is in flight", async () => {
  let saved = false;
  const asked = serve(7, () => {
    if (!saved) {
      saved = true;
      save(3);
    }
  });
  await expect(pullChanges(client, "user")).resolves.toBe(true);
  expect(asked).toEqual([5, 3]);
  expect(entities.size).toBe(7);
  expect(state?.revision).toBe(7);
});

it("reports changes when another tab applies the same revisions first", async () => {
  let saved = false;
  const asked = serve(7, () => {
    if (!saved) {
      saved = true;
      save(7);
    }
  });
  await expect(pullChanges(client, "user")).resolves.toBe(true);
  expect(asked).toEqual([5, 7]);
  expect(entities.size).toBe(7);
});
