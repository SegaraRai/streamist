import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { PlaybackHostBridge } from "#lib/playback/host/host-link.ts";

/** The player in the app's host, which goes on while the window shows another page. */
export function playbackHost(_client: ClientContext): PlaybackHostBridge | null {
  return {
    send: (message) =>
      invoke("playback_session", {
        message,
      }),
    listen: (handler) => listen("playback://session", ({ payload }) => handler(payload as never)),
  };
}
