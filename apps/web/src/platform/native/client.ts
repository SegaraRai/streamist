import { msg } from "@lingui/core/macro";
import { installMediaUrlResolver } from "@streamist/client/media";
import { invoke } from "@tauri-apps/api/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import type { MediaFolder } from "#lib/offline/media-folder.ts";
import { notEnoughStorage } from "#lib/offline/offline-space.ts";

import { resolveNativeMediaUrl } from "./media-url";

/** The client the page runs in. */
export const platform: "web" | "native" = "native";

/** The Tauri host owns offline media files; the URI scheme has no service worker. */
export const usesServiceWorker = false;

let installed = false;

/**
 * Installs the host's adapters for this document. A native document belongs to the one scope its
 * URL names; another account or profile is another document.
 */
export function installPlatform(client: ClientContext): void {
  if (installed) {
    return;
  }
  installed = true;
  installMediaUrlResolver((source, purpose) =>
    resolveNativeMediaUrl(source, purpose, client.scope.prefix),
  );
}

export type Account = {
  id: string;
  origin: string;
  username: string;
  displayName: string;
  profileId: string | null;
};

export async function accounts() {
  return invoke<{ lastOpened: string | null; accounts: Account[] }>("native_accounts");
}

/** Records that `account` opens as `profile` and returns the path of that scope. */
export async function openAccount(account: string, profile: string | null): Promise<string> {
  return invoke<string>("native_account_open", { account, profile });
}

/** The path that opens `profile` of the page's account. */
export async function openProfile(client: ClientContext, profile: string | null): Promise<string> {
  return openAccount(client.scope.account ?? "", profile);
}

/** The origin of the server the page's account belongs to. */
export async function instanceOrigin(client: ClientContext): Promise<string | null> {
  const { accounts: signedIn } = await accounts();
  return signedIn.find(({ id }) => id === client.scope.account)?.origin ?? null;
}

/** Null where the system does not let the app keep its files in a folder of the user's choice. */
export async function mediaFolder(): Promise<MediaFolder | null> {
  return invoke<MediaFolder | null>("offline_folder");
}

async function moveMedia<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    const { kind, needed, free } = error as {
      kind?: string;
      needed: number;
      free: number;
    };
    if (kind === "full") {
      throw notEnoughStorage(needed, free);
    }
    if (kind === "inUse") {
      throw new LocalizedError(
        msg`The folder “Streamist Offline” there already holds something else. Choose another place.`,
      );
    }
    throw error;
  }
}

/** Asks for a folder and moves the saved music there. It tells whether one was picked. */
export async function chooseMediaFolder(title: string): Promise<boolean> {
  return moveMedia("offline_folder_choose", { title });
}

export async function resetMediaFolder(): Promise<void> {
  await moveMedia("offline_folder_reset");
}

export async function switchAccount(): Promise<void> {
  await invoke("playback_clear");
  window.location.assign("/login");
}
