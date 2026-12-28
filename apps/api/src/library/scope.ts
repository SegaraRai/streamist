import type { Profile, PublicLibraryEntity } from "@streamist/core/library";

import type { LibraryDurableObject } from "./durable-object.ts";
import { requestedProfile } from "./profiles.ts";
import countSeen from "./queries/seen/count-seen.sql";
import listEntryTracks from "./queries/seen/list-entry-tracks.sql";
import listSeenChanges from "./queries/seen/list-seen-changes.sql";
import listSeen from "./queries/seen/list-seen.sql";
import type { LibraryCaller } from "./types.ts";

/** IDs in one bound value: 39 bytes each in JSON, and a value holds at most 2 MB. */
export const IDS_AT_ONCE = 20_000;

export const SCOPED_TYPES = [
  "album",
  "artist",
  "attachment",
  "image",
  "playlist",
  "tag",
  "track",
] as const;

export type ScopedType = (typeof SCOPED_TYPES)[number];

/** What the caller's profile sees of the library, which the views of `seen-schema.ts` decide. */
export class LibraryScope {
  readonly lib: LibraryDurableObject;
  readonly profile: Profile;

  constructor(lib: LibraryDurableObject, caller: LibraryCaller) {
    this.lib = lib;
    this.profile = requestedProfile(lib, caller);
  }

  get isOwner(): boolean {
    return this.profile.kind === "owner";
  }

  /** Whether the entity exists and the profile sees it. */
  has(type: ScopedType, id: string): boolean {
    return this.visible(type, [id]).has(id);
  }

  /** Returns those of `ids` that exist and that the profile sees. */
  visible(type: ScopedType, ids: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (let start = 0; start < ids.length; start += IDS_AT_ONCE) {
      for (const { id } of listSeen.runSync(this.lib.sql, {
        profileId: this.profile.id,
        type,
        idsJson: JSON.stringify(ids.slice(start, start + IDS_AT_ONCE)),
      })) {
        found.add(id);
      }
    }
    return found;
  }

  /** Returns how many entities of a type the profile sees. */
  count(type: ScopedType): number {
    return countSeen.runSync(this.lib.sql, {
      profileId: this.profile.id,
      type,
    }).count;
  }
}

/** Lists every entity that the profile sees and the number of its last change. */
export function visibleEntities(
  scope: LibraryScope,
): { type: ScopedType; id: string; seq: number }[] {
  return SCOPED_TYPES.flatMap((type) =>
    listSeenChanges
      .runSync(scope.lib.sql, {
        profileId: scope.profile.id,
        type,
      })
      .map(({ id, seq }) => ({
        type,
        id,
        seq,
      })),
  );
}

/** Takes the tracks that the profile does not see out of the playlists among `entities`. */
export function withVisibleEntries(
  scope: LibraryScope,
  entities: readonly PublicLibraryEntity[],
): void {
  const playlists = entities.filter((entity) => entity.entityType === "playlist");
  if (scope.isOwner || playlists.length === 0) {
    return;
  }
  const visible = new Set<string>(
    listEntryTracks
      .runSync(scope.lib.sql, {
        profileId: scope.profile.id,
        idsJson: JSON.stringify(playlists.map(({ id }) => id)),
      })
      .map(({ id }) => id),
  );
  for (const playlist of playlists) {
    playlist.entries = playlist.entries.filter(({ trackId }) => visible.has(trackId));
  }
}
