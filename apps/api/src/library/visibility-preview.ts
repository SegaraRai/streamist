import {
  previewVisibility,
  tagNameKey,
  type PublicLibraryEntity,
  type VisibilityPreview,
  type VisibilityPreviewRequest,
} from "@streamist/core/library";
import type { LibraryPart } from "@streamist/core/library-part";
import { compareNames } from "@streamist/core/text";

import { PartReader, entitiesWithNames, tagsWithUsage } from "./parts.ts";
import { ownerProfiles, profileRules } from "./profiles.ts";
import listTagsOfAlbums from "./queries/related-entities/list-tags-of-albums.sql";
import listTagsOfTracks from "./queries/related-entities/list-tags-of-tracks.sql";
import listTrackAlbums from "./queries/related-entities/list-track-albums.sql";
import type { LibraryScope } from "./scope.ts";
import { searchPage } from "./search.ts";

/** No limit, in SQLite. */
const ALL = -1;

/** Returns the current visibility counts for a saved profile, or undefined if the profile does not exist. */
function savedPolicy({ lib }: LibraryScope, profileId: string | undefined) {
  const profile = ownerProfiles(lib).find(({ id }) => id === profileId);
  return (
    profile && {
      defaultVisibility: profile.defaultVisibility,
      rules: profileRules(lib, profile.id),
    }
  );
}

/** Direct tags attached to each album or track. */
function tagsOf(scope: LibraryScope, owner: "album" | "track"): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  const query = owner === "album" ? listTagsOfAlbums : listTagsOfTracks;
  for (const { id, tag_id: tagId } of query.runSync(scope.lib.sql)) {
    const listed = tags.get(id);
    if (listed) {
      listed.push(tagId);
    } else {
      tags.set(id, [tagId]);
    }
  }
  return tags;
}

/** Previews profile visibility for unsaved rules, matching `previewVisibility`. */
export function visibilityPreview(
  scope: LibraryScope,
  request: VisibilityPreviewRequest,
): VisibilityPreview & {
  entities: PublicLibraryEntity[];
  tagUsage?: LibraryPart["tagUsage"];
} {
  const { type } = request;
  const q = request.q?.trim();
  const reader = new PartReader(scope);
  const tags = tagsWithUsage(scope).toSorted((left, right) => compareNames(left.name, right.name));
  const albumTags = tagsOf(scope, "album");
  const trackTags = tagsOf(scope, "track");
  const albumIds = new Map<string, string>(
    listTrackAlbums.runSync(scope.lib.sql).map((row) => [row.id, row.album_id]),
  );

  let found: ReadonlySet<string> | undefined;
  if (q && type === "tag") {
    const key = tagNameKey(q);
    found = new Set(tags.flatMap(({ id, name }) => (tagNameKey(name).includes(key) ? [id] : [])));
  } else if (q) {
    const { page } = searchPage(scope, q, {
      kinds: [type as Exclude<typeof type, "tag">],
      offset: 0,
      limit: Number.POSITIVE_INFINITY,
    });
    found = new Set(page.map(({ id }) => id));
  }

  const preview = previewVisibility(
    {
      album: reader.firstAlbums(ALL).map((id) => ({
        id,
        tagIds: albumTags.get(id) ?? [],
      })),
      track: reader.firstTracks(ALL).map((id) => ({
        id,
        albumId: albumIds.get(id)!,
        tagIds: trackTags.get(id) ?? [],
      })),
      playlist: reader.firstNamed("playlist", ALL).map((id) => ({ id })),
      tag: tags,
    },
    request,
    {
      found,
      saved: savedPolicy(scope, request.orderedBy),
    },
  );

  const shown = new Set(preview.items.map(({ id }) => id));
  return {
    ...preview,
    entities: entitiesWithNames(scope, [...shown]),
    ...(type === "tag" && {
      tagUsage: Object.fromEntries(
        tags.flatMap(({ id, albums, tracks }) =>
          shown.has(id) ? [[id, { albums, tracks }] as const] : [],
        ),
      ),
    }),
  };
}
