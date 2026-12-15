import { installMediaUrlResolver } from "@streamist/client/media";
import { invoke } from "@tauri-apps/api/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";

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

export async function switchAccount(): Promise<void> {
  await invoke("playback_clear");
  window.location.assign("/login");
}
