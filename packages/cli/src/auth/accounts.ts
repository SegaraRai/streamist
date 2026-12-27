import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { ProfileIdSchema } from "@streamist/core/library";
import { z } from "zod";

/** Resolves a bare host such as `streamist.example.com` to its HTTPS origin. */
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
      /** Default profile used by commands unless overridden; omitted for the owner profile. */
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

/** Atomically replaces a file in the config directory with user-only permissions (0600). */
export async function writePrivateFile(path: string, contents: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = join(dirname(path), randomUUID() + ".tmp");
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function saveAccounts(data: Accounts, dir = directory) {
  await writePrivateFile(join(dir, "accounts.json"), JSON.stringify(schema.parse(data), null, 2));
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
