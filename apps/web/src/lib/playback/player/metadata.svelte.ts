import { browser } from "$app/env";
import type { Track } from "@streamist/client";
import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { PlaybackQueueItem } from "@streamist/client/playback-presentation";
import type { User } from "@streamist/core";
import { untrack } from "svelte";

import { getTrackText, type TrackText } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { OfflineState } from "#lib/offline/offline-state.svelte.ts";
import { ArtworkPrefetcher } from "#lib/playback/artwork-prefetch.ts";
import { updateMediaSession } from "#lib/playback/media-session.ts";
import { playbackMedia } from "#lib/playback/playback-media.ts";
import { queueNeighbors } from "#lib/playback/queue-neighbors.ts";
import type { PlaybackQuality } from "#lib/settings/device-settings.ts";
import { platform } from "#platform/client";

export interface MetadataHost {
  readonly client: ClientContext;
  readonly offline: OfflineState;
  readonly user: User | null;
}

export interface MediaSessionControls {
  readonly isPlaying: () => boolean;
  readonly toggle: () => void;
  readonly playNext: () => void;
  readonly playPrevious: () => void;
  readonly seek: (seconds: number) => void;
}

export interface MetadataWatchSource {
  readonly current: () => Track | null;
  readonly queue: () => readonly PlaybackQueueItem<Track>[];
  readonly currentIndex: () => number;
  readonly upcoming: () => readonly PlaybackQueueItem<Track>[];
  readonly audio: () => PlaybackBackend | null;
  readonly ownsAudio: () => boolean;
  readonly media: (track: Track) => ReturnType<typeof playbackMedia>;
  readonly syncMediaSession: () => void;
}

/**
 * Manages track text (lyrics and comments), artwork prefetching, and keeping system media
 * controls in step when a playing track's metadata or artwork changes.
 */
export class PlayerMetadata {
  readonly #host: MetadataHost;
  readonly #artworkPrefetcher = new ArtworkPrefetcher();

  #trackTexts = new Map<string, Promise<TrackText>>();
  #currentText = $state<(TrackText & { trackId: string }) | null>(null);
  /** The track whose metadata the system controls show, as last sent. */
  #shownMetadata: { trackId: string; key: string } | null = null;
  #stopWatching: (() => void) | null = null;

  constructor(host: MetadataHost) {
    this.#host = host;
  }

  lyricsFor(track: Track | null): string | null {
    if (!track || this.#currentText?.trackId !== track.id) {
      return null;
    }
    return this.#currentText.lyrics || null;
  }

  offlineUrl(track: Track): string | undefined {
    return this.#host.offline.urlFor(track.id);
  }

  media(
    track: Track,
    options: {
      selectedVariantId: string | null;
      quality: PlaybackQuality;
      gain: number;
    },
  ): ReturnType<typeof playbackMedia> {
    return playbackMedia(track, {
      offlineUrl: this.offlineUrl(track),
      artworkOverride: this.#artworkPrefetcher.convertedFor(track),
      selectedVariantId: options.selectedVariantId,
      quality: options.quality,
      gain: options.gain,
      locale: this.#host.user?.locale,
    });
  }

  /** Reads a track's comment and lyrics once per version, since the library snapshot omits them. */
  trackText(track: Track): Promise<TrackText> {
    const key = `${track.id}@${track.updatedAt ?? ""}`;
    let text = this.#trackTexts.get(key);
    if (!text) {
      text = getTrackText(this.#host.client, track.id);
      text.catch(() => this.#trackTexts.delete(key));
      this.#trackTexts.set(key, text);
    }
    return text;
  }

  /** Takes the words of the current track that came with the page. */
  seedText(trackId: string, text: TrackText) {
    this.#currentText = {
      trackId,
      ...text,
    };
  }

  loadCurrentText(track: Track | null, isStillCurrent: (trackId: string) => boolean) {
    if (!track || this.#currentText?.trackId === track.id) {
      return;
    }
    this.trackText(track).then(
      (text) => {
        if (isStillCurrent(track.id)) {
          this.#currentText = { trackId: track.id, ...text };
        }
      },
      // Lyrics are optional: offline or failed reads simply leave the panel without them.
      () => {},
    );
  }

  syncMediaSession(track: Track | null, controls: MediaSessionControls) {
    if (!browser || !track) {
      return;
    }
    updateMediaSession(track, {
      play: () => {
        if (!controls.isPlaying()) {
          controls.toggle();
        }
      },
      pause: () => {
        if (controls.isPlaying()) {
          controls.toggle();
        }
      },
      nextTrack: () => {
        controls.playNext();
      },
      previousTrack: () => {
        controls.playPrevious();
      },
      seekTo: (seconds) => {
        controls.seek(seconds);
      },
    });
  }

  watch(source: MetadataWatchSource) {
    this.stop();
    this.#stopWatching = $effect.root(() => {
      $effect(() => {
        this.#follow(source);
      });
    });
  }

  stop() {
    this.#stopWatching?.();
    this.#stopWatching = null;
  }

  /**
   * Prefetches artwork for the current track and its neighbors, and updates system media controls
   * and the volume if the current track's metadata or gain changes while playing.
   */
  #follow(source: MetadataWatchSource) {
    const track = source.current();
    if (!track) {
      this.#shownMetadata = null;
      return;
    }
    const neighbors = queueNeighbors(source.queue(), source.currentIndex(), source.upcoming());
    const convertForSmtc =
      platform === "native" &&
      typeof navigator !== "undefined" &&
      /Windows/iu.test(navigator.userAgent);
    const key = JSON.stringify([
      track.title,
      track.artist,
      track.album,
      track.artwork?.id ?? null,
      source.media(track)?.gain ?? null,
    ]);
    const shown = this.#shownMetadata;
    this.#shownMetadata = { trackId: track.id, key };

    untrack(() => {
      this.#artworkPrefetcher.prefetch([track, neighbors.next?.track, neighbors.previous?.track], {
        convertForSmtc,
        onConverted: (convertedId) => {
          const active = source.current();
          if (!active || !source.ownsAudio() || active.artwork?.id !== convertedId) {
            return;
          }
          const media = source.media(active);
          const audio = source.audio();
          if (media && audio && audio.source === new URL(media.source, location.href).href) {
            void audio.updateMetadata(media).catch(() => {});
          }
        },
      });
    });

    if (!shown || shown.trackId !== track.id || shown.key === key) {
      return;
    }
    untrack(() => {
      if (!source.ownsAudio()) {
        return;
      }
      source.syncMediaSession();
      const media = source.media(track);
      const audio = source.audio();
      if (media && audio && audio.source === new URL(media.source, location.href).href) {
        void audio.updateMetadata(media).catch(() => {});
      }
    });
  }
}
