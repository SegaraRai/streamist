import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { PlaybackHostBridge } from "#lib/playback/host/host-link.ts";

/** A browser page plays by itself. */
export function playbackHost(_client: ClientContext): PlaybackHostBridge | null {
  return null;
}
