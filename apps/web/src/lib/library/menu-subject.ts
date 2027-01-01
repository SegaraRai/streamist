import type { Collection, Track } from "@streamist/client";

import { showsHeaderArtwork } from "#lib/shell/page-header.svelte.ts";
import type { MenuSubject } from "#lib/ui/menu-sheet-subject.ts";

export function trackSubject(track: Track): MenuSubject {
  return {
    title: track.title,
    subtitle: track.artist,
    artwork: {
      id: track.albumId ?? track.id,
      title: track.album,
      artwork: track.artwork,
    },
  };
}

export function collectionSubject(collection: Collection): MenuSubject {
  return {
    title: collection.title,
    subtitle: collection.artist,
    artwork: showsHeaderArtwork(collection)
      ? {
          id: collection.id,
          title: collection.title,
          artwork: collection.artwork,
          kind: collection.kind,
        }
      : undefined,
  };
}
