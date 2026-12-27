import type { PlaybackHostBridge } from "@streamist/player/host-link";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { ClientContext } from "#lib/client-context.svelte.ts";

/** Bridge to the native host's background playback engine, which persists across page navigations. */
export function playbackHost(_client: ClientContext): PlaybackHostBridge | null {
  return {
    send: (message) =>
      invoke("playback_session", {
        message,
      }),
    listen: (handler) => listen("playback://session", ({ payload }) => handler(payload as never)),
  };
}
