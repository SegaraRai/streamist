import type { Entity } from "@streamist/core/library";
import type { LibraryRelation, libraryCommandReadScope } from "@streamist/core/management";

import type { LibraryDurableObject } from "./durable-object.ts";
import { readEntities, type EntityRef } from "./entities.ts";
import listAlbumAttachments from "./queries/related-entities/list-album-attachments.sql";
import listAlbumTracks from "./queries/related-entities/list-album-tracks.sql";
import listCreditedWorks from "./queries/related-entities/list-credited-works.sql";
import listImageVariants from "./queries/related-entities/list-image-variants.sql";
import listOwnerImages from "./queries/related-entities/list-owner-images.sql";
import listSameOwnerImages from "./queries/related-entities/list-same-owner-images.sql";
import listTaggedWorks from "./queries/related-entities/list-tagged-works.sql";
import listTrackAudioVariants from "./queries/related-entities/list-track-audio-variants.sql";
import listTrackPlaylists from "./queries/related-entities/list-track-playlists.sql";

/** Each finds its entities by an index, whatever the size of the library. */
const relations = {
  albumTracks: listAlbumTracks,
  albumAttachments: listAlbumAttachments,
  trackPlaylists: listTrackPlaylists,
  trackAudioVariants: listTrackAudioVariants,
  creditedWorks: listCreditedWorks,
  taggedWorks: listTaggedWorks,
  ownerImages: listOwnerImages,
  imageVariants: listImageVariants,
  sameOwnerImages: listSameOwnerImages,
} satisfies Record<LibraryRelation, unknown>;

/** The entities that a command reads by their relations to others, in the order they last changed. */
export function relatedEntities(
  lib: LibraryDurableObject,
  related: ReturnType<typeof libraryCommandReadScope>["related"],
): Entity[] {
  const found = new Map<string, EntityRef>();
  const follow = (relation: LibraryRelation, ids: readonly string[]): string[] => {
    const refs = relations[relation].runSync(lib.sql, {
      idsJson: JSON.stringify(ids),
    });
    for (const ref of refs) {
      found.set(ref.id, ref);
    }
    return refs.map(({ id }) => id);
  };
  for (const { relation, of, followedBy = [] } of related) {
    const ids = follow(relation, of);
    for (const next of followedBy) {
      follow(next, ids);
    }
  }
  return readEntities(
    lib,
    [...found.values()].toSorted(
      (left, right) => left.revision - right.revision || (left.id < right.id ? -1 : 1),
    ),
  );
}
