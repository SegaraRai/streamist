import { randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";

import { editConflict, ok } from "../src/library/result.ts";
import { browserRequest } from "./http-fixtures.ts";

vi.mock("cloudflare:workers", () => ({ DurableObject: Object, WorkflowEntrypoint: Object }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

/** Sends requests to a library that accepts everything, or that refuses to save. */
function open({ refuses = false } = {}) {
  const announce = vi.fn(async (_type: string) => {});
  const background: Promise<unknown>[] = [];
  const answer = async () => (refuses ? editConflict("Changed elsewhere") : ok({}));
  const library = {
    announce,
    closeConnections: async () => {},
    countRequest: async () => 1,
    policy: async () => ({ text: "", version: 0, updatedAt: null }),
    savePolicy: answer,
    changeProfile: answer,
    createProfile: answer,
    purgeTrash: async () => ok({ purged: 1 }),
    purgePlays: async () => ok({ purged: 1 }),
    visibilityPreview: async () => Response.json(ok({})),
  };
  return {
    announce,
    send: async (method: string, path: string, body?: unknown) => {
      const { status } = await browserRequest(
        { userId: randomUUIDv7(), library, background },
        method,
        path,
        body === undefined ? {} : { body: JSON.stringify(body) },
      );
      await Promise.all(background);
      return status;
    },
  };
}

const PROFILE = `/manage/profiles/${randomUUIDv7()}`;
const profile = { name: "Kids", defaultVisibility: "visible" };

it.each([
  ["PUT", "/manage/library/policy", { text: "New", baseVersion: 0 }],
  ["POST", "/manage/profiles", profile],
  ["PUT", PROFILE, { ...profile, rules: [], baseRevision: 0 }],
  ["PATCH", PROFILE, { name: "Children" }],
  ["PUT", `${PROFILE}/rules`, { rules: [] }],
  ["DELETE", PROFILE],
  ["DELETE", "/manage/library/trash"],
  ["PATCH", "/manage/account", { displayName: "New name" }],
  ["PATCH", "/manage/account/grants/grant", { name: "Laptop" }],
  ["DELETE", "/manage/account/sessions/0197a3a6-6f6c-7000-8000-000000000000"],
  ["DELETE", "/manage/account/passkeys/passkey"],
])("tells the account's devices about %s %s", async (method, path, body?: unknown) => {
  const { announce, send } = open();
  expect(await send(method, path, body)).toBeLessThan(300);
  expect(announce).toHaveBeenCalledExactlyOnceWith("account");
});

it("tells them nothing about requests that change nothing", async () => {
  const { announce, send } = open();
  expect(await send("GET", "/manage/library/policy")).toBe(200);
  const preview = { ...profile, rules: [], type: "album" };
  expect(await send("POST", "/manage/profiles/visibility-preview", preview)).toBe(200);
  const refusing = open({ refuses: true });
  expect(
    await refusing.send("PUT", "/manage/library/policy", { text: "New", baseVersion: 0 }),
  ).toBe(409);
  expect(announce).not.toHaveBeenCalled();
  expect(refusing.announce).not.toHaveBeenCalled();
});
