import { randomUUID } from "node:crypto";
import { access as canAccess, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import type { AsyncEntry } from "@napi-rs/keyring";
import { z } from "zod";

import { STANDALONE_KEYRING_FILENAME, standaloneDirectory } from "../shared/standalone.ts";
import { credentialKey, directory, writePrivateFile, type Account } from "./accounts.ts";
import { withFileLock } from "./lock.ts";
import type { TokenStore } from "./oauth.ts";

const SERVICE = "app.streamist.cli";

type Entry = Pick<AsyncEntry, "getPassword" | "setPassword" | "deleteCredential">;

/** Opens an entry of the system keyring; throws where there is no keyring. */
export type OpenEntry = (username: string) => Entry;

/** Where an account's tokens are kept: the system keyring, or a file where Linux has none. */
export type TokenPlace = "keyring" | "file";

interface Storage {
  dir?: string;
  open?: OpenEntry;
  linux?: boolean;
}

/** Loads the keyring from npm, or from the file next to a standalone executable. */
async function systemKeyring(): Promise<OpenEntry> {
  const { AsyncEntry } = standaloneDirectory
    ? (createRequire(import.meta.url)(
        join(standaloneDirectory, STANDALONE_KEYRING_FILENAME),
      ) as typeof import("@napi-rs/keyring"))
    : await import("@napi-rs/keyring");
  // Left to choose, the library falls back to the kernel's keyring, which forgets a sign-in when
  // the SSH connection ends, the computer restarts or a few days pass, depending on the system.
  return (username) =>
    new AsyncEntry(SERVICE, username, {
      linux: {
        store: "secret-service",
      },
    });
}

/** Whether a keyring error says that there is no Secret Service, rather than a locked one. */
const missing = (error: unknown) => (error as { code?: unknown }).code === "PlatformFailure";

function unusable(cause: unknown) {
  return new Error(
    "The Secret Service of this computer is locked or has no keyring. Unlock it and try again, or " +
      "set DBUS_SESSION_BUS_ADDRESS=disabled: to keep the sign-in in an unencrypted file instead.",
    { cause },
  );
}

export const credentialsDirectory = (dir = directory) => join(dir, "credentials");

/** Finds out where a new sign-in can be kept, by keeping something there for a moment. */
export async function chooseTokenPlace({
  dir = directory,
  open,
  linux = process.platform === "linux",
}: Storage = {}): Promise<TokenPlace> {
  if (!linux) {
    return "keyring";
  }
  const openEntry = open ?? (await systemKeyring());
  const name = "check-" + randomUUID();
  try {
    const entry = openEntry(name);
    await entry.setPassword("check");
    await entry.deleteCredential();
    return "keyring";
  } catch (error) {
    if (!missing(error)) {
      throw unusable(error);
    }
  }
  const path = join(credentialsDirectory(dir), name);
  await writePrivateFile(path, "");
  await rm(path);
  return "file";
}

const accessSchema = z.object({
  token: z.string(),
  expiresAt: z.number(),
});

const fileSchema = z.object({
  refreshToken: z.string(),
  access: accessSchema,
});

/**
 * The account's tokens, in the system keyring or, on Linux without one, in a file. Processes take
 * turns on a lock file in the config directory, because the server rotates refresh tokens and
 * revokes a sign-in whose old one is used again.
 *
 * `place` says where a new sign-in goes. Without it the tokens stay where they are: the file
 * counts while it exists, as a desktop session has a keyring that an SSH session of the same
 * user lacks.
 */
export async function accountTokens(
  entry: Account,
  {
    dir = directory,
    open,
    linux = process.platform === "linux",
    place,
  }: Storage & { place?: TokenPlace } = {},
) {
  const openEntry = open ?? (await systemKeyring());
  const key = credentialKey(entry);
  const path = join(credentialsDirectory(dir), key + ".json");

  async function readFromFile() {
    if (!linux) {
      return undefined;
    }
    try {
      return fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw new Error(`Could not read the sign-in kept in ${path}`, { cause: error });
    }
  }

  const fileExists = () =>
    linux
      ? canAccess(path).then(
          () => true,
          () => false,
        )
      : Promise.resolve(false);

  /** Runs `task` on the keyring; `absent` is the answer where there is none. */
  async function inKeyring<T, U>(
    task: (refresh: Entry, access: Entry) => Promise<T>,
    absent: () => U,
  ): Promise<T | U> {
    try {
      return await task(openEntry(key), openEntry(key + ".access"));
    } catch (error) {
      if (!linux) {
        throw error;
      }
      if (missing(error)) {
        return absent();
      }
      throw unusable(error);
    }
  }

  return {
    exclusive: (task) => withFileLock(join(dir, "locks", key + ".lock"), task),
    async refreshToken() {
      const file = await readFromFile();
      return (
        file?.refreshToken ??
        (await inKeyring(
          async (refresh) => (await refresh.getPassword()) ?? undefined,
          () => undefined,
        ))
      );
    },
    async access() {
      const file = await readFromFile();
      if (file) {
        return file.access;
      }
      return inKeyring(
        async (_refresh, access) => {
          const parsed = accessSchema.safeParse(
            JSON.parse((await access.getPassword().catch(() => undefined)) ?? "null"),
          );
          return parsed.success ? parsed.data : undefined;
        },
        () => undefined,
      );
    },
    async save(refreshToken, current) {
      if ((place ?? ((await fileExists()) ? "file" : "keyring")) === "file") {
        await writePrivateFile(path, JSON.stringify({ refreshToken, access: current }));
        return;
      }
      await inKeyring(
        async (refresh, access) => {
          await refresh.setPassword(refreshToken);
          await access.setPassword(JSON.stringify(current));
        },
        () => {
          throw new Error("The Secret Service of this computer is gone. Sign in again.");
        },
      );
      if (linux) {
        await rm(path, { force: true });
      }
    },
    async clear() {
      const kept = await fileExists();
      if (kept) {
        await rm(path, { force: true });
      }
      try {
        await inKeyring(
          async (refresh, access) => {
            await access.deleteCredential().catch(() => false);
            await refresh.deleteCredential();
          },
          () => undefined,
        );
      } catch (error) {
        // The sign-in was the file's; an older one in a locked keyring cannot be reached.
        if (!kept) {
          throw error;
        }
      }
    },
  } satisfies TokenStore & {
    clear(): Promise<void>;
  };
}
