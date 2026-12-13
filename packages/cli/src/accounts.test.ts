import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it, expect } from "vite-plus/test";

import {
  saveAccounts,
  readAccounts,
  selected,
  serverOrigin,
  environmentTarget,
  credentialKey,
} from "./accounts.ts";
import { browserSession } from "./oauth.ts";

it("partitions same-host users and same-user origins, persists selection without secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "streamist-account-"));
  try {
    const a = {
      name: "default",
      userId: randomUUID(),
      displayName: "Alice",
      origin: "https://test.example",
    };
    const b = { ...a, userId: randomUUID(), name: "other" };
    expect(credentialKey(a)).not.toBe(credentialKey({ ...a, userId: b.userId }));
    expect(credentialKey(a)).not.toBe(credentialKey({ ...a, origin: "https://other.example" }));
    const withSecret = { ...a, refresh_token: "sensitive" };
    await saveAccounts({ selected: "other", accounts: [withSecret, b] }, dir);
    expect(await readFile(join(dir, "accounts.json"), "utf8")).not.toContain("sensitive");
    const data = await readAccounts(dir);
    expect(selected(data)).toEqual(b);
    expect(selected(data, "default")).toEqual(a);
    expect(selected({ accounts: data.accounts })).toEqual(a);
    expect(() => selected(data, "missing")).toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("keeps CI credentials separate from configured accounts", () => {
  const env = { STREAMIST_ACCESS_TOKEN: "secret", STREAMIST_ORIGIN: "https://ci.example" };
  expect(environmentTarget("other", env)).toBeUndefined();
  expect(environmentTarget(undefined, env)?.origin.origin).toBe(env.STREAMIST_ORIGIN);
  expect(() => environmentTarget(undefined, { STREAMIST_ACCESS_TOKEN: "secret" })).toThrow();
  for (const url of [
    "http://remote.test",
    "https://name@example.com",
    "https://example.com/api",
    "https://example.com/?a",
  ]) {
    expect(() => serverOrigin(url)).toThrow();
  }
});
it("rotates credentials on resume and rejects redirects", async () => {
  const saved: string[] = [];
  const session = browserSession(
    new URL("https://test.example"),
    async (url, init) => {
      expect(new Request(url).url).toBe("https://test.example/oauth/token");
      expect(init?.redirect).toBe("error");
      return Response.json({
        access_token: "a".repeat(43),
        refresh_token: "b".repeat(64),
        expires_in: 600,
      });
    },
    async (token) => {
      saved.push(token);
    },
  );
  await session.resume("c".repeat(64));
  expect(await session.access()).toBe("a".repeat(43));
  expect(saved).toEqual(["b".repeat(64)]);
});
