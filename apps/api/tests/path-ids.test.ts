import { randomUUID, randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";

import { browserRequest } from "./http-fixtures.ts";

vi.mock("cloudflare:workers", () => ({ DurableObject: Object, WorkflowEntrypoint: Object }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));
vi.mock("../src/ops/readiness.ts", async (original) => ({
  ...(await original<typeof import("../src/ops/readiness.ts")>()),
  requireMediaTransform: async () => null,
}));

const ID = randomUUIDv7();
/** Profiles made before they got UUIDv7, and sessions, have random ones. */
const RANDOM_ID = randomUUID();
/** No ID has this form. */
const NO_ID = "no id/of ours";

/** Sends a request, and answers what the library and the accounts database were asked with. */
async function send(
  method: string,
  path: string,
  { id = ID, body }: { id?: string; body?: string | undefined } = {},
) {
  const bound: unknown[] = [];
  const library = new Proxy(
    {},
    {
      get:
        (_target, name) =>
        async (...values: unknown[]) => {
          bound.push(...values);
          return name === "jobItems"
            ? { ok: true, data: { items: [] } }
            : { ok: false, status: 404, message: "Not found" };
        },
    },
  );
  const { status } = await browserRequest(
    { userId: randomUUIDv7(), library, bound },
    method,
    path.replaceAll(":id", encodeURIComponent(id)),
    body === undefined ? {} : { body },
  );
  return { status, bound };
}

const NAME = '{"name":"Name"}';

it.each([
  ["GET", "/library/tracks/:id/analysis"],
  ["GET", "/library/tracks/:id/details"],
  ["GET", "/library/tracks/:id/file-tags"],
  ["GET", "/library/redirects/album/:id"],
  ["GET", "/library/redirects/artist/:id"],
  ["GET", "/library/jobs/:id"],
  ["POST", "/library/jobs/:id/retry"],
  ["POST", "/library/jobs/:id/cloud"],
  ["DELETE", "/library/jobs/:id"],
  ["GET", "/manage/profiles/:id/rules"],
  ["PUT", "/manage/profiles/:id/rules", '{"rules":[]}'],
  ["PATCH", "/manage/profiles/:id", NAME],
  ["DELETE", "/manage/profiles/:id"],
  ["POST", "/manage/library/trash/:id/restore"],
  ["POST", "/manage/library/trash/:id/originals"],
  ["DELETE", "/manage/library/trash/:id"],
  ["DELETE", "/manage/account/sessions/:id"],
  ["GET", "/uploads/:id"],
  ["DELETE", "/uploads/:id"],
  ["GET", "/uploads/local-jobs/:id"],
  ["POST", "/uploads/local-jobs/:id/items/:id/claim"],
])(
  "%s %s looks up an ID, and finds nothing by what is none",
  async (method, path, body?: string) => {
    const found = await send(method, path, { body });
    expect(found.status).not.toBe(400);
    expect(found.bound).toContain(ID);

    const missing = await send(method, path, { id: NO_ID, body });
    expect(missing.status).toBe(404);
    expect(missing.bound).not.toContain(NO_ID);
  },
);

it.each([
  ["GET", "/manage/profiles/:id/rules"],
  ["DELETE", "/manage/account/sessions/:id"],
])("%s %s takes a random UUID too", async (method, path) => {
  expect((await send(method, path, { id: RANDOM_ID })).bound).toContain(RANDOM_ID);
});

it.each([
  ["PATCH", "/manage/account/grants/:id", NAME],
  ["DELETE", "/manage/account/grants/:id"],
  ["PATCH", "/manage/account/passkeys/:id", NAME],
  ["DELETE", "/manage/account/passkeys/:id"],
  ["DELETE", "/manage/instance/invitations/:id"],
])("%s %s looks up an ID of any form", async (method, path, body?: string) => {
  const { status, bound } = await send(method, path, { id: NO_ID, body });
  expect(status).not.toBe(400);
  expect(bound).toContain(NO_ID);
});

it("returns 404 for invalid path IDs before validating the request body", async () => {
  const body = '{"rules":1}';
  expect((await send("PUT", "/manage/profiles/:id/rules", { id: NO_ID, body })).status).toBe(404);
  expect((await send("PUT", "/manage/profiles/:id/rules", { body })).status).toBe(400);
});

it("returns 404 for entity types that do not support redirects", async () => {
  expect((await send("GET", "/library/redirects/track/:id")).status).toBe(404);
});

it("returns 404 for malformed archive tokens without querying D1", async () => {
  const { status, bound } = await send("GET", "/media/archives/:id", { id: NO_ID });
  expect(status).toBe(404);
  expect(bound).toEqual([]);
});
