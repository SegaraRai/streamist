import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import {
  credentialKey,
  environmentTarget,
  readAccounts,
  saveAccounts,
  selected,
  serverOrigin,
} from "./accounts.ts";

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
    "",
    "example.com/api",
    "name@example.com",
    "http:example.com",
    "ftp://example.com",
  ]) {
    expect(() => serverOrigin(url)).toThrow("Expected an HTTPS server URL or domain");
  }
});

it("takes a bare host as its HTTPS origin", () => {
  for (const [value, origin] of [
    ["streamist.example.com", "https://streamist.example.com"],
    [" streamist.example.com:8443/ ", "https://streamist.example.com:8443"],
    ["localhost:8787", "https://localhost:8787"],
    ["https://streamist.example.com", "https://streamist.example.com"],
    ["http://localhost:8787", "http://localhost:8787"],
  ] as const) {
    expect(serverOrigin(value).origin).toBe(origin);
  }
});
