import type { Track } from "@streamist/client";
import { createPlaybackBackend } from "@streamist/client/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";
import { prefetchCount, type PlayerEnvironment } from "@streamist/player";
import { PlaybackConnect } from "@streamist/player/connect";

import { createFixturePlaybackLink, fixturesEnabled } from "#fixtures/playback";
import { deviceId as storedDeviceId } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import { pageCookies, writePageCookie } from "#lib/page-cookies.ts";
import { playbackDeviceKind } from "#lib/playback/device.ts";
import { pageWakeups } from "#lib/playback/page-wakeups.ts";
import { holdPlay, savePlay, sendPlays } from "#lib/playback/plays-outbox.ts";
import { platform } from "#platform/client";

import { failureMessages } from "./failure-messages.ts";
import type { PlayerMetadata } from "./metadata.svelte.ts";
import { loadSavedPlayer, savePlayerState } from "./persistence.ts";
import { reactiveCell } from "./reactive-cell.svelte.ts";

/** Host dependencies required to construct a browser-side `PlayerEnvironment`. */
export interface PageEnvironmentHost {
  error: UiMessage | null;
  readonly client: ClientContext;
  readonly library: LibraryState;
}

/** Creates a `PlayerEnvironment` backed by browser APIs, IndexedDB, and Web Audio. */
export function pageEnvironment(
  host: PageEnvironmentHost,
  metadata: PlayerMetadata,
): PlayerEnvironment {
  const deviceId = (userId: string) => storedDeviceId(host.client, userId) as DeviceId;
  return {
    cell: reactiveCell,
    failed: (failure) => {
      host.error = failureMessages[failure];
    },
    get deviceKind() {
      return playbackDeviceKind(platform, navigator.userAgent);
    },
    deviceId,
    isOnline: () => navigator.onLine,

    openBackend: () => createPlaybackBackend(),
    // Preview/fixture libraries do not serve playable audio.
    silent: fixturesEnabled,
    resolveSource: (source) => new URL(source, location.href).href,
    offlineUrl: (trackId) => metadata.offlineUrl(trackId),
    readyArtwork: (track: Track) => metadata.readyArtwork(track),
    prefetchCount: () => prefetchCount(navigator),
    showInSystemControls: (track, controls) => {
      metadata.syncMediaSession(track, controls);
    },

    openLink: (userId, handlers, resolve) => {
      const { client, library } = host;
      // Persist device ID in a cookie so SSR renders subsequent requests for this device.
      writePageCookie(pageCookies.device, deviceId(userId), client.href("/"));
      const fixtureLink = createFixturePlaybackLink(
        handlers,
        library.tracks.map(({ id }) => id as TrackId),
        resolve,
      );
      return fixtureLink ?? new PlaybackConnect(client.api, handlers, pageWakeups);
    },

    loadPlayer: (userId, resolve, prepare) =>
      loadSavedPlayer(host.client, userId, resolve, prepare),
    savePlayer: (userId, snapshot) => savePlayerState(host.client, userId, snapshot),

    holdPlay,
    savePlay: (userId, play, open) => savePlay(host.client, userId, play, open),
    sendPlays: (userId) => sendPlays(host.client, userId),
  };
}
