import { HtmlPlaybackBackend } from "./html-playback.ts";
import type { PlaybackBackend } from "./playback-backend.ts";

/** Creates the browser audio playback backend for standalone web pages. */
export async function createPlaybackBackend(): Promise<PlaybackBackend> {
  return new HtmlPlaybackBackend();
}
