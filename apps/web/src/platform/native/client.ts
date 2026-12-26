import { msg } from "@lingui/core/macro";
import { installMediaUrlResolver } from "@streamist/client/media";
import { Channel, invoke } from "@tauri-apps/api/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import type { MediaFolder } from "#lib/offline/media-folder.ts";
import { notEnoughStorage } from "#lib/offline/offline-space.ts";
import { closeOpenMenu } from "#lib/ui/popover.ts";

import { installHistoryKeys } from "./history-keys.ts";
import { resolveNativeMediaUrl } from "./media-url.ts";

/** The licenses of the libraries in this client. */
export async function loadLicenses(): Promise<string> {
  return (await import("#lib/about/licenses-native.txt?raw")).default;
}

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
  installHistoryKeys();
  // The back button of Android asks for this first; see `prepare-android-project.ts`.
  Object.assign(window, {
    streamistCloseMenu: closeOpenMenu,
  });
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
  return invoke<{
    lastOpened: string | null;
    accounts: Account[];
  }>("native_accounts");
}

/** Records that `account` opens as `profile` and returns the path of that scope. */
export async function openAccount(account: string, profile: string | null): Promise<string> {
  return invoke<string>("native_account_open", {
    account,
    profile,
  });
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

/** Unknown to a first render: the app's pages are served from its own origin, not the server's. */
export function renderedInstanceOrigin(_url: { origin: string }): string | null {
  return null;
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

/** Whether the host has a transcoder, which only the Windows app ships. */
export async function canConvertLocally(): Promise<boolean> {
  return invoke<boolean>("conversion_available").catch(() => false);
}

const PIECE_BYTES = 8 * 1024 * 1024;

/**
 * Gives the host the original it will convert, which the page has and the host cannot read. It is
 * sent in pieces, as the host takes each one whole.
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

/** Lets the host convert an import committed for local transcoding. */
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

/** What the user closes on this system, and whether the app stays then. */
export interface ClosingChoice {
  /** The app, swiped away from the recent ones, or its window. */
  what: "app" | "window";
  stays: boolean;
}

/** The host keeps the choice: it needs it when no page is there. */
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
 * Makes the app ask before it closes, or nothing again. On Android only an update closes it; the
 * system asks nothing when it ends an app.
 */
export async function askBeforeClosing(question: CloseQuestion | null): Promise<void> {
  await invoke("close_guard", {
    question,
  }).catch(() => {});
}

export interface AvailableUpdate {
  version: string;
  /** Whether the app can install it, rather than only say where to get it. */
  installs: boolean;
  /** Whether the app opens again by itself after that. */
  reopens: boolean;
}

/** Whether the host looks for updates, which only a released app does. */
export async function canUpdate(): Promise<boolean> {
  return invoke<boolean>("update_supported").catch(() => false);
}

export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  return invoke<AvailableUpdate | null>("update_check");
}

/** Downloads the newest version and closes the app for it, unless the user wants it to stay. */
export async function installUpdate(onProgress: (percent: number) => void): Promise<void> {
  await invoke("update_install", {
    progress: new Channel<number>(onProgress),
  });
}

export async function switchAccount(): Promise<void> {
  // The music plays on until a page of another account opens.
  window.location.assign("/login");
}

/** Opens the sign-in after a sign-out, with no way back to the pages of the account that is gone. */
export async function leaveAccount(): Promise<void> {
  await invoke("history_forget").catch((error: unknown) => {
    console.error("could not forget the pages of the account", error);
  });
  window.location.replace("/login");
}
