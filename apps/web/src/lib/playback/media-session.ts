import type { Track } from "#lib/types.ts";

export interface MediaSessionActions {
  play(): void;
  pause(): void;
  nextTrack(): void;
  previousTrack(): void;
  seekTo(seconds: number): void;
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
    artwork: track.artwork
      ? [
          {
            src: track.artwork.canonicalSrc ?? track.artwork.src,
            sizes:
              track.artwork.width && track.artwork.height
                ? `${track.artwork.width}x${track.artwork.height}`
                : undefined,
          },
        ]
      : undefined,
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
