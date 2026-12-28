import type { LibraryView, LibraryViewOptions } from "@streamist/core/library-part";
import {
  playbackSummary,
  playerView,
  playerViewTrackIds,
  type PlayerView,
} from "@streamist/core/playback";

import type { LibraryDurableObject } from "./durable-object.ts";
import { nativeMediaJson, nativeMediaOrigin } from "./media.ts";
import { entitiesWithNames, libraryPart, playerLibrary } from "./parts.ts";
import { listProfiles } from "./profiles.ts";
import { readTrackDetails } from "./public-library.ts";
import type { BootstrapMetadata } from "./routes.ts";
import { LibraryScope } from "./scope.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** The player as the profile sees it, with the entities and texts that it shows. */
function pagePlayer(
  lib: LibraryDurableObject,
  scope: LibraryScope,
  view: LibraryView,
  overview: BootstrapMetadata["overview"],
): PlayerView | null | undefined {
  if (!overview) {
    return undefined;
  }
  const player = playerView(overview, playerLibrary(scope));
  if (!player) {
    return player;
  }
  player.entities = entitiesWithNames(scope, playerViewTrackIds(player));
  if (view === "now-playing") {
    const details = readTrackDetails(lib, player.current.trackId);
    if (details.ok) {
      const { comment, lyrics } = details.data;
      player.text = {
        comment,
        lyrics,
      };
    }
  }
  return player;
}

/** What the profile plays or played last, without tracks that it does not see. */
function pagePlayback(scope: LibraryScope, overview: BootstrapMetadata["overview"]) {
  const playback = overview ? playbackSummary(overview.session) : null;
  if (!playback || scope.isOwner) {
    return playback;
  }
  const { currentTrackId, playing, trackIds } = playback;
  const visible = scope.visible("track", [
    ...trackIds,
    ...(currentTrackId ? [currentTrackId] : []),
  ]);
  const current = currentTrackId && visible.has(currentTrackId) ? currentTrackId : null;
  return {
    ...playback,
    currentTrackId: current,
    playing: current !== null && playing,
    trackIds: trackIds.filter((id) => visible.has(id)),
  };
}

/** Answers with all that rendering a page takes: the session, the player and what `view` shows. */
export function servePage(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  view: LibraryView,
  options: LibraryViewOptions,
  { session, overview }: BootstrapMetadata,
): Response {
  const startedAt = performance.now();
  const scope = new LibraryScope(lib, caller);
  const revision = currentRevision(lib);
  const json = JSON.stringify({
    ok: true,
    data: {
      session: {
        ...session,
        revision,
        user: {
          ...session.user,
          revision,
        },
      },
      profiles: listProfiles(lib, caller).data,
      playback: pagePlayback(scope, overview),
      player: pagePlayer(lib, scope, view, overview),
      library: {
        revision,
        ...libraryPart(scope, view, options),
      },
    },
  });
  const origin = nativeMediaOrigin(caller);
  return new Response(origin ? nativeMediaJson(json, origin) : json, {
    headers: {
      "cache-control": "private, no-store",
      "content-type": "application/json; charset=utf-8",
      "server-timing": `page;dur=${(performance.now() - startedAt).toFixed(1)}`,
      "x-streamist-revision": String(revision),
      "x-streamist-profile-id": scope.profile.id,
    },
  });
}
