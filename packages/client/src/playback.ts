import { HtmlPlaybackBackend } from "./html-playback.ts";
import type { PlaybackBackend } from "./playback-backend.ts";

/** The audio of a page that plays by itself. */
export async function createPlaybackBackend(): Promise<PlaybackBackend> {
  return new HtmlPlaybackBackend();
}
