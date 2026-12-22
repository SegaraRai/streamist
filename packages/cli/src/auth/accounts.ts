import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

import { ProfileIdSchema } from "@streamist/core";
import { z } from "zod";

import { STANDALONE_KEYRING_FILENAME, standaloneDirectory } from "../shared/standalone.ts";
import { withFileLock } from "./lock.ts";
import type { TokenStore } from "./oauth.ts";

/** A bare host such as `streamist.example.com` means its HTTPS origin. */
export function serverOrigin(value: string) {
  const url = URL.parse(value.includes("://") ? value : "https://" + value.trim());
  if (
    !url ||
    url.href !== url.origin + "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    )
  ) {
    throw new Error("Expected an HTTPS server URL or domain, without credentials or a path.");
  }
  return url;
}

export const accountName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}_.-]+$/u);

const schema = z.object({
  selected: accountName.optional(),
  accounts: z.array(
    z.object({
      name: accountName,
      origin: z.string(),
      userId: z.uuid(),
      displayName: z.string(),
      /** The profile commands use unless told otherwise; none for the owner's. */
      profile: ProfileIdSchema.optional(),
    }),
  ),
});

export type Accounts = z.infer<typeof schema>;

export type Account = Accounts["accounts"][number];

export const directory = join(
  process.env.APPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "streamist",
);

export async function readAccounts(dir = directory): Promise<Accounts> {
  try {
    const data = schema.parse(JSON.parse(await readFile(join(dir, "accounts.json"), "utf8")));
    for (const entry of data.accounts) {
      entry.origin = serverOrigin(entry.origin).origin;
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { accounts: [] };
    }
    throw error;
  }
}

export async function saveAccounts(data: Accounts, dir = directory) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, randomUUID() + ".tmp");
  await writeFile(temp, JSON.stringify(schema.parse(data), null, 2), { flag: "wx", mode: 0o600 });
  await rename(temp, join(dir, "accounts.json"));
}

export function selected(data: Accounts, name?: string) {
  const key = name ?? data.selected ?? "default";
  const entry = data.accounts.find((a) => a.name === key);
  if (!entry) {
    throw new Error("Unknown account " + key + ". Run streamist login SERVER [--account NAME].");
  }
  return entry;
}

export function credentialKey(entry: Account) {
  return createHash("sha256")
    .update(JSON.stringify([serverOrigin(entry.origin).origin, entry.userId, entry.name]))
    .digest("hex");
}

type Keyring = typeof import("@napi-rs/keyring");

/** Loads the keyring from npm, or from the file next to a standalone executable. */
async function keyring(): Promise<Keyring> {
  if (standaloneDirectory) {
    const require = createRequire(import.meta.url);
    return require(join(standaloneDirectory, STANDALONE_KEYRING_FILENAME)) as Keyring;
  }
  return import("@napi-rs/keyring");
}

const accessSchema = z.object({
  token: z.string(),
  expiresAt: z.number(),
});

/**
 * The account's tokens in the system keyring. Processes take turns on a lock file in the config
 * directory, because the server rotates refresh tokens and revokes a sign-in whose old one is
 * used again.
 */
export async function accountTokens(entry: Account, dir = directory) {
  const { AsyncEntry } = await keyring();
  const key = credentialKey(entry);
  const refresh = new AsyncEntry("app.streamist.cli", key);
  const access = new AsyncEntry("app.streamist.cli", key + ".access");
  return {
    exclusive: (task) => withFileLock(join(dir, "locks", key + ".lock"), task),
    async refreshToken() {
      return (await refresh.getPassword()) ?? undefined;
    },
    async access() {
      const parsed = accessSchema.safeParse(
        JSON.parse((await access.getPassword().catch(() => undefined)) ?? "null"),
      );
      return parsed.success ? parsed.data : undefined;
    },
    async save(refreshToken, current) {
      await refresh.setPassword(refreshToken);
      await access.setPassword(JSON.stringify(current));
    },
    async clear() {
      await access.deleteCredential().catch(() => false);
      await refresh.deleteCredential();
    },
  } satisfies TokenStore & {
    clear(): Promise<void>;
  };
}

export function environmentTarget(name: string | undefined, env: NodeJS.ProcessEnv) {
  if (name !== undefined) {
    return undefined;
  }
  if (env.STREAMIST_ACCESS_TOKEN && !env.STREAMIST_ORIGIN) {
    throw new Error("STREAMIST_ACCESS_TOKEN requires STREAMIST_ORIGIN");
  }
  return env.STREAMIST_ORIGIN
    ? {
        origin: serverOrigin(env.STREAMIST_ORIGIN),
        token: env.STREAMIST_ACCESS_TOKEN,
      }
    : undefined;
}
