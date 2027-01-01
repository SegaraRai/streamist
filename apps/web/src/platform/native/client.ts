import { msg } from "@lingui/core/macro";
import { installMediaUrlResolver } from "@streamist/client/media";
import { Channel, invoke } from "@tauri-apps/api/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import type { MediaFolder } from "#lib/offline/media-folder.ts";
import { notEnoughStorage } from "#lib/offline/offline-space.ts";
import { closeMenuOrDialog } from "#lib/ui/popover.ts";
import { target } from "#platform/target";

import { installHistoryKeys } from "./history-keys.ts";
import { resolveNativeMediaUrl } from "./media-url.ts";
import { followPlayingPage } from "./playing-page.ts";

/** Loads the third-party license text bundled with the native client. */
export async function loadLicenses(): Promise<string> {
  return (await import("#lib/about/licenses-native.txt?raw")).default;
}

/** Active client platform identifier. */
export const platform: "web" | "native" = "native";

/** The Tauri host owns offline media files; the URI scheme has no service worker. */
export const usesServiceWorker = false;

let installed = false;

/**
 * Installs native host adapters for the current document. Each native document is bound to the
 * single account/profile scope encoded in its URL; switching accounts or profiles loads a new document.
 */
export function installPlatform(client: ClientContext): void {
  if (installed) {
    return;
  }
  installed = true;
  installHistoryKeys();
  // Invoked by the Android back-button handler before navigating back; see `prepare-android-project.ts`.
  Object.assign(window, {
    streamistCloseMenu: closeMenuOrDialog,
  });
  installMediaUrlResolver((source, purpose) =>
    resolveNativeMediaUrl(source, purpose, client.scope.prefix),
  );
  if (target === "android") {
    void followPlayingPage(client);
  }
}

export type Account = {
  id: string;
  origin: string;
  username: string;
  displayName: string;
  profileId: string | null;
};

export async function accounts() {
  return invoke<{
    lastOpened: string | null;
    accounts: Account[];
  }>("native_accounts");
}

/** Persists `profile` as the active profile for `account` and returns its scoped route path. */
export async function openAccount(account: string, profile: string | null): Promise<string> {
  return invoke<string>("native_account_open", {
    account,
    profile,
  });
}

/** Returns the scoped route path for `profile` under the current account. */
export async function openProfile(client: ClientContext, profile: string | null): Promise<string> {
  return openAccount(client.scope.account ?? "", profile);
}

/** Returns the server origin associated with the current account. */
export async function instanceOrigin(client: ClientContext): Promise<string | null> {
  const { accounts: signedIn } = await accounts();
  return signedIn.find(({ id }) => id === client.scope.account)?.origin ?? null;
}

/** Always null during SSR because native pages are served from the app's custom origin, not the server's. */
export function renderedInstanceOrigin(_url: { origin: string }): string | null {
  return null;
}

/** Returns the configured offline media folder, or null on platforms without user-selectable storage folders. */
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
        msg`The folder “Streamist Offline” already contains other files. Choose another location.`,
      );
    }
    throw error;
  }
}

/** Prompts the user to pick a folder and moves offline media there; returns whether a folder was selected. */
export async function chooseMediaFolder(title: string): Promise<boolean> {
  return moveMedia("offline_folder_choose", { title });
}

export async function resetMediaFolder(): Promise<void> {
  await moveMedia("offline_folder_reset");
}

/** Returns whether the native host ships a local transcoder (Windows only). */
export async function canConvertLocally(): Promise<boolean> {
  return invoke<boolean>("conversion_available").catch(() => false);
}

const PIECE_BYTES = 8 * 1024 * 1024;

/**
 * Transfers an original media file from the WebView to the native host for local transcoding.
 * Sent in fixed-size chunks because the host buffers each IPC payload in memory.
 */
export async function handOverOriginal(
  client: ClientContext,
  sourceFileId: string,
  file: Blob,
): Promise<void> {
  let offset = 0;
  do {
    const piece = await file.slice(offset, offset + PIECE_BYTES).arrayBuffer();
    await invoke("conversion_receive", piece, {
      headers: {
        "x-account": client.scope.account ?? "",
        "x-file": sourceFileId,
        "x-offset": String(offset),
        "x-size": String(file.size),
      },
    });
    offset += piece.byteLength;
  } while (offset < file.size);
}

/** Starts local transcoding on the native host for a committed import job. */
export async function convertLocally(
  client: ClientContext,
  jobId: string,
  sourceFileIds: readonly string[],
): Promise<void> {
  await invoke("conversion_start", {
    account: client.scope.account,
    job: jobId,
    files: sourceFileIds,
  });
}

/** Platform close target and whether the app stays running in the background when closed. */
export interface ClosingChoice {
  /** Whether the user closes a desktop window or swipes away a mobile app from recents. */
  what: "app" | "window";
  stays: boolean;
}

/** Reads the background-on-close preference stored in the native host (needed when no WebView is open). */
export async function closingChoice(): Promise<ClosingChoice | null> {
  return invoke<ClosingChoice>("closing");
}

export async function chooseClosing(stays: boolean): Promise<void> {
  await invoke("closing_set", {
    stays,
  });
}

export interface CloseQuestion {
  title: string;
  message: string;
  close: string;
  stay: string;
}

/**
 * Configures or clears a confirmation prompt before closing the app. On Android this only guards
 * update-triggered restarts because the OS does not prompt when terminating apps.
 */
export async function askBeforeClosing(question: CloseQuestion | null): Promise<void> {
  await invoke("close_guard", {
    question,
  }).catch(() => {});
}

export interface AvailableUpdate {
  version: string;
  /** Whether the app can install the update directly rather than linking to a download page. */
  installs: boolean;
  /** Whether the app automatically relaunches after installing the update. */
  reopens: boolean;
}

/** Returns whether this build supports update checks (enabled only in release builds). */
export async function canUpdate(): Promise<boolean> {
  return invoke<boolean>("update_supported").catch(() => false);
}

export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  return invoke<AvailableUpdate | null>("update_check");
}

/** Downloads and installs the latest release, closing the app unless the user cancels. */
export async function installUpdate(onProgress: (percent: number) => void): Promise<void> {
  await invoke("update_install", {
    progress: new Channel<number>(onProgress),
  });
}

/** Always false: the app contains its pages, so only an app update changes them. */
export function pageOutdated(): boolean {
  return false;
}

export async function switchAccount(): Promise<void> {
  // Playback continues until a page for another account is opened.
  window.location.assign("/login");
}

/** Clears navigation history for the signed-out account and redirects to `/login`. */
export async function leaveAccount(): Promise<void> {
  await invoke("history_forget").catch((error: unknown) => {
    console.error("could not forget the pages of the account", error);
  });
  window.location.replace("/login");
}
