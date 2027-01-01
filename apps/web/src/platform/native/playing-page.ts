import { goto } from "$app/navigation";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { closeMenusAndDialogs } from "#lib/ui/popover.ts";

import { scopeFromPath } from "./scope.ts";

/** Goes to the page the user asked for by tapping the Android media notification, if any. */
async function openPlayingPage(client: ClientContext): Promise<void> {
  const path = await invoke<string | null>("playing_page");
  if (!path || !closeMenusAndDialogs() || path === location.pathname) {
    return;
  }
  if (scopeFromPath(path)?.prefix === client.scope.prefix) {
    await goto(path);
  } else {
    // Each account and profile has a document of its own.
    location.assign(path);
  }
}

/** Follows taps on the Android media notification, including one made while this page loaded. */
export async function followPlayingPage(client: ClientContext): Promise<void> {
  await listen("playback://open-page", () => {
    void openPlayingPage(client);
  });
  await openPlayingPage(client);
}
