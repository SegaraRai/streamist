import type { ArtworkSource, Track } from "@streamist/client";
import { artworkSourcesUpTo } from "@streamist/core/library";

export interface MediaSessionActions {
  play(): void;
  pause(): void;
  nextTrack(): void;
  previousTrack(): void;
  seekTo(seconds: number): void;
}

const MEDIA_SESSION_MAX_WIDTH = 640;

/**
 * Builds the `MediaMetadata.artwork` list from an artwork's renditions up to 640 px wide, so the
 * browser can pick the size that fits the OS media notification or lock screen.
 */
export function mediaSessionArtwork(artwork: ArtworkSource | undefined): MediaImage[] | undefined {
  if (!artwork) {
    return undefined;
  }
  const chosen = artworkSourcesUpTo(artwork.sources, MEDIA_SESSION_MAX_WIDTH);
  if (chosen.length === 0) {
    return undefined;
  }
  return chosen.map((source) => ({
    src: source.canonicalSrc ?? source.src,
    sizes: `${String(source.width)}x${String(source.height)}`,
  }));
}

/** Shows a track in the system's media controls and routes their buttons to the player. */
export function updateMediaSession(track: Track, actions: MediaSessionActions): void {
  if (!("mediaSession" in navigator)) {
    return;
  }

  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: mediaSessionArtwork(track.artwork) ?? [],
  });

  navigator.mediaSession.setActionHandler("play", () => {
    actions.play();
  });
  navigator.mediaSession.setActionHandler("pause", () => {
    actions.pause();
  });
  navigator.mediaSession.setActionHandler("nexttrack", () => {
    actions.nextTrack();
  });
  navigator.mediaSession.setActionHandler("previoustrack", () => {
    actions.previousTrack();
  });
  navigator.mediaSession.setActionHandler("seekto", ({ seekTime }) => {
    if (seekTime !== undefined) {
      actions.seekTo(seekTime);
    }
  });
}
