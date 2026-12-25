import type { PlaybackHostBridge } from "@streamist/player/host-link";

import type { ClientContext } from "#lib/client-context.svelte.ts";

/** A browser page plays by itself. */
export function playbackHost(_client: ClientContext): PlaybackHostBridge | null {
  return null;
}
