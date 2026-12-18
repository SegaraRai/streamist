import { parseArtworkSrcset } from "#lib/offline/offline-tracks.ts";
import type { Track } from "#lib/types.ts";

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
export function mediaSessionArtwork(artwork: Track["artwork"]): MediaImage[] | undefined {
  if (!artwork) {
    return undefined;
  }
  const ratio =
    artwork.width && artwork.height && artwork.width > 0 ? artwork.height / artwork.width : null;
  const entries = parseArtworkSrcset(artwork.srcset);
  if (entries.length > 0) {
    const within = entries.filter(({ width }) => width <= MEDIA_SESSION_MAX_WIDTH);
    const chosen = within.length > 0 ? within : [entries[0]];
    return chosen.map(({ url, width }) => ({
      src: url,
      sizes: ratio
        ? `${String(width)}x${String(Math.max(1, Math.round(width * ratio)))}`
        : undefined,
    }));
  }
  return [
    {
      src: artwork.canonicalSrc ?? artwork.src,
      sizes:
        artwork.width && artwork.height
          ? `${String(artwork.width)}x${String(artwork.height)}`
          : undefined,
    },
  ];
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
    artwork: mediaSessionArtwork(track.artwork),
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
