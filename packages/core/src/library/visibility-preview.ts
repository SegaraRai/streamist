import { z } from "zod";

import {
  LibraryProfileRulesReplaceRequestSchema,
  ProfileDefaultVisibilitySchema,
  effectiveProfileSubjectVisibility,
  projectProfileVisibility,
  type ProfileVisibilitySubjectType,
} from "./profiles.ts";
import { SEARCH_QUERY_MAX_LENGTH } from "./search.ts";

const SubjectTypeSchema = z.enum(["album", "track", "playlist", "tag"]);

/** Request to preview unsaved profile visibility rules for a paginated slice of a single entity kind. */
export const VisibilityPreviewRequestSchema = LibraryProfileRulesReplaceRequestSchema.extend({
  defaultVisibility: ProfileDefaultVisibilitySchema,
  type: SubjectTypeSchema,
  /** Filters results to visible items, hidden items, or items with an explicit rule override. */
  only: z.enum(["visible", "hidden", "override"]).optional(),
  /** Filters results to items matching this search query. */
  q: z.string().max(SEARCH_QUERY_MAX_LENGTH).optional(),
  /**
   * Profile ID whose saved visibility determines the initial sort order (visible items first),
   * keeping the list order stable while editing rules.
   */
  orderedBy: z.uuid().optional(),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(200).default(100),
});

export type VisibilityPreviewRequest = z.infer<typeof VisibilityPreviewRequestSchema>;

const CountSchema = z.int().nonnegative();

export const VisibilityPreviewSchema = z.object({
  /** Total item counts per entity kind. */
  counts: z.object({
    album: CountSchema,
    track: CountSchema,
    playlist: CountSchema,
    tag: CountSchema,
  }),
  /** Number of visible items of the requested kind, regardless of the `only` and `q` filters. */
  visible: CountSchema,
  /** Number of items of the requested kind with a rule of their own, regardless of the filters. */
  overrides: CountSchema,
  /** Total number of items matching the `only` and `q` filters. */
  total: CountSchema,
  items: z.array(
    z.object({
      id: z.string(),
      visible: z.boolean(),
      /** Explanation when effective visibility differs from the profile default or the item's own rule. */
      reason: z.string().nullable(),
    }),
  ),
});

export type VisibilityPreview = z.infer<typeof VisibilityPreviewSchema>;

type Rules = z.infer<typeof LibraryProfileRulesReplaceRequestSchema>["rules"];

/** Subjects that visibility rules can target, ordered by each kind's default list order. */
export interface VisibilitySubjects {
  album: readonly {
    id: string;
    tagIds: readonly string[];
  }[];
  track: readonly {
    id: string;
    albumId: string;
    tagIds: readonly string[];
  }[];
  playlist: readonly {
    id: string;
  }[];
  tag: readonly {
    id: string;
  }[];
}

/** Computes effective visibility for all subjects of a given kind. */
function visibilityOf(
  subjects: VisibilitySubjects,
  type: ProfileVisibilitySubjectType,
  policy: {
    defaultVisibility: "visible" | "hidden";
    rules: Rules;
  },
) {
  const projection = projectProfileVisibility({
    ...policy,
    tracks: subjects.track,
    albumIds: subjects.album.map(({ id }) => id),
    albumTagIds: new Map(subjects.album.map(({ id, tagIds }) => [id, tagIds])),
    playlistIds: subjects.playlist.map(({ id }) => id),
  });
  const effects = new Map(
    policy.rules.flatMap((rule) =>
      rule.subjectType === type ? [[rule.subjectId as string, rule.effect] as const] : [],
    ),
  );
  const shown = {
    album: projection.visibleAlbumIds,
    track: projection.visibleTrackIds,
    playlist: projection.visiblePlaylistIds,
  };
  return {
    effects,
    reasons: projection.visibilityReasons,
    // Tags do not have intrinsic visibility; report the effective state of their rule.
    visible: (id: string) =>
      type === "tag"
        ? effectiveProfileSubjectVisibility({
            defaultVisibility: policy.defaultVisibility,
            effect: effects.get(id),
          })
        : shown[type].has(id),
  };
}

export function previewVisibility(
  subjects: VisibilitySubjects,
  { type, only, offset, limit, rules, defaultVisibility }: VisibilityPreviewRequest,
  {
    found,
    saved,
  }: {
    /** Set of matching subject IDs when a search query is active. */
    found?: ReadonlySet<string> | undefined;
    /** Saved visibility policy of the profile specified by `orderedBy`. */
    saved?:
      | {
          defaultVisibility: "visible" | "hidden";
          rules: Rules;
        }
      | undefined;
  } = {},
): VisibilityPreview {
  const now = visibilityOf(subjects, type, {
    defaultVisibility,
    rules,
  });
  const all = subjects[type].map(({ id }) => id);
  const before = saved && visibilityOf(subjects, type, saved);
  const ordered = before
    ? [...all.filter((id) => before.visible(id)), ...all.filter((id) => !before.visible(id))]
    : all;
  const left = ordered.filter(
    (id) =>
      (!found || found.has(id)) &&
      (only === undefined ||
        (only === "override" ? now.effects.has(id) : now.visible(id) === (only === "visible"))),
  );
  return {
    counts: {
      album: subjects.album.length,
      track: subjects.track.length,
      playlist: subjects.playlist.length,
      tag: subjects.tag.length,
    },
    visible: all.filter((id) => now.visible(id)).length,
    overrides: all.filter((id) => now.effects.has(id)).length,
    total: left.length,
    items: left.slice(offset, offset + limit).map((id) => ({
      id,
      visible: now.visible(id),
      reason: now.reasons.get(`${type}:${id}`) ?? null,
    })),
  };
}
