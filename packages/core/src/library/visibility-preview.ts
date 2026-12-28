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

/** Asks what a profile would show with rules that are not saved yet, a stretch of one kind at a time. */
export const VisibilityPreviewRequestSchema = LibraryProfileRulesReplaceRequestSchema.extend({
  defaultVisibility: ProfileDefaultVisibilitySchema,
  type: SubjectTypeSchema,
  /** Lists only what is shown or hidden, or what has a rule of its own. */
  only: z.enum(["visible", "hidden", "override"]).optional(),
  /** Lists only what a search for this finds. */
  q: z.string().max(SEARCH_QUERY_MAX_LENGTH).optional(),
  /**
   * A profile whose saved rules put what they show first. The order thus stays as it is while rules
   * are edited.
   */
  orderedBy: z.uuid().optional(),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(200).default(100),
});

export type VisibilityPreviewRequest = z.infer<typeof VisibilityPreviewRequestSchema>;

const CountSchema = z.int().nonnegative();

export const VisibilityPreviewSchema = z.object({
  /** How many there are of each kind. */
  counts: z.object({
    album: CountSchema,
    track: CountSchema,
    playlist: CountSchema,
    tag: CountSchema,
  }),
  /** Of the kind asked for, whatever `only` and `q` leave. */
  visible: CountSchema,
  overrides: CountSchema,
  /** How many are left by `only` and `q`. */
  total: CountSchema,
  items: z.array(
    z.object({
      id: z.string(),
      visible: z.boolean(),
      /** Why it is not as the profile's default or its own rule says. */
      reason: z.string().nullable(),
    }),
  ),
});

export type VisibilityPreview = z.infer<typeof VisibilityPreviewSchema>;

type Rules = z.infer<typeof LibraryProfileRulesReplaceRequestSchema>["rules"];

/** What rules can be about, each kind in the order of its list. */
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

/** Tells for each subject of a kind whether it is shown. */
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
    // Tags have no visibility of their own, but show what their rule does.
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
    /** What the search found, if there is one. */
    found?: ReadonlySet<string> | undefined;
    /** The policy of the profile that `orderedBy` names. */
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
