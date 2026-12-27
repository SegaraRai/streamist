import type { PlaybackHostBridge } from "@streamist/player/host-link";

import type { ClientContext } from "#lib/client-context.svelte.ts";

/** Returns null on web because audio playback runs directly inside the browser page. */
export function playbackHost(_client: ClientContext): PlaybackHostBridge | null {
  return null;
}
