import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { accountTokens, chooseTokenPlace, credentialsDirectory, type OpenEntry } from "./tokens.ts";

const account = {
  name: "default",
  userId: randomUUID(),
  displayName: "Alice",
  origin: "https://test.example",
};
const access = { token: "access", expiresAt: 1 };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "streamist-tokens-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const failure = (code: string) => Object.assign(new Error(code), { code });

/** Simulates @napi-rs/keyring behavior on Linux when no Secret Service is available. */
const absent: OpenEntry = () => {
  throw failure("PlatformFailure");
};

/** Simulates @napi-rs/keyring behavior when the Secret Service is locked or unwritable. */
const locked: OpenEntry = () => {
  const refuse = () => Promise.reject(failure("NoStorageAccess"));
  return { getPassword: refuse, setPassword: refuse, deleteCredential: refuse };
};

function memory() {
  const entries = new Map<string, string>();
  const open: OpenEntry = (name) => ({
    getPassword: async () => entries.get(name) ?? null,
    setPassword: async (value) => {
      entries.set(name, value);
    },
    deleteCredential: async () => entries.delete(name),
  });
  return { entries, open };
}

const files = () => readdir(credentialsDirectory(dir)).catch(() => []);

it("selects the keyring when available and falls back to a file only when absent", async () => {
  const { entries, open } = memory();
  expect(await chooseTokenPlace({ dir, open, linux: true })).toBe("keyring");
  expect(entries.size).toBe(0);
  expect(await chooseTokenPlace({ dir, open: absent, linux: true })).toBe("file");
  expect(await files()).toEqual([]);
  await expect(chooseTokenPlace({ dir, open: locked, linux: true })).rejects.toThrow("locked");
  // Non-Linux platforms always use the system keyring and surface its errors directly.
  expect(await chooseTokenPlace({ dir, open: absent, linux: false })).toBe("keyring");
});

it("stores, updates, and clears credentials in a user-only file", async () => {
  const storage = { dir, open: absent, linux: true };
  const signedIn = await accountTokens(account, { ...storage, place: "file" });
  expect(await signedIn.refreshToken()).toBeUndefined();
  await signedIn.save("first", access);

  const later = await accountTokens(account, storage);
  expect(await later.refreshToken()).toBe("first");
  expect(await later.access()).toEqual(access);
  const [name] = await files();
  const path = join(credentialsDirectory(dir), name!);
  if (process.platform !== "win32") {
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(credentialsDirectory(dir))).mode & 0o777).toBe(0o700);
    await chmod(path, 0o644);
  }
  await later.save("second", access);
  expect(await later.refreshToken()).toBe("second");
  expect(await readFile(path, "utf8")).not.toContain("first");
  expect(await files()).toEqual([name]);
  if (process.platform !== "win32") {
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  }

  await later.clear();
  expect(await files()).toEqual([]);
  expect(await later.refreshToken()).toBeUndefined();
});

it("prefers an existing credentials file over the keyring until credentials are saved to the keyring", async () => {
  const { entries, open } = memory();
  await (
    await accountTokens(account, { dir, open: absent, linux: true, place: "file" })
  ).save("over ssh", access);
  const desktop = await accountTokens(account, { dir, open, linux: true });
  await desktop.save("renewed", access);
  expect(await desktop.refreshToken()).toBe("renewed");
  expect(entries.size).toBe(0);

  await (
    await accountTokens(account, { dir, open, linux: true, place: "keyring" })
  ).save("desktop", access);
  expect(await files()).toEqual([]);
  expect(await desktop.refreshToken()).toBe("desktop");
  await desktop.clear();
  expect(entries.size).toBe(0);
});

it("reports a locked keyring error instead of treating credentials as missing", async () => {
  const tokens = await accountTokens(account, { dir, open: locked, linux: true });
  await expect(tokens.refreshToken()).rejects.toThrow("locked");
  await expect(tokens.save("refresh", access)).rejects.toThrow("locked");
  expect(await files()).toEqual([]);
});

it("never falls back to file storage on non-Linux platforms", async () => {
  const { entries, open } = memory();
  const tokens = await accountTokens(account, { dir, open, linux: false });
  await tokens.save("refresh", access);
  expect(entries.size).toBe(2);
  expect(await files()).toEqual([]);
  const broken = await accountTokens(account, { dir, open: absent, linux: false });
  await expect(broken.refreshToken()).rejects.toThrow("PlatformFailure");
});
