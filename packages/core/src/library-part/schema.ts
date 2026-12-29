import { z } from "zod";

/**
 * Maximum list items included in a partial library response (96 = 8 rows of 12 columns,
 * evenly divisible by 2, 3, 4, 6, and 8 columns).
 */
export const PART_LIST_LENGTH = 96;

/** Maximum tracks included in a partial response for a single collection. */
export const PART_COLLECTION_TRACKS = 300;

/** The most items that one request for a stretch of a list returns. */
export const LIST_STRETCH_MAX = 500;

/** The kinds of things that a list or a search can hold. */
export const LIST_KINDS = ["album", "artist", "playlist", "track"] as const;

/** Additional inputs needed by specific views beyond the library index. */
export interface LibraryViewOptions {
  /** Recently played track IDs (newest first) used by the `home` view. */
  recent?: readonly string[] | undefined;
  /** Search query string used by the `search` view. */
  query?: string | undefined;
}

/** How many there are of each kind that a list or a search can hold. */
const CountsSchema = z.object({
  album: z.int().nonnegative(),
  artist: z.int().nonnegative(),
  playlist: z.int().nonnegative(),
  track: z.int().nonnegative(),
});

export type KindCounts = z.infer<typeof CountsSchema>;

/** Named page views with dedicated library subsets, plus `none` for pages needing no entities. */
const PageViewSchema = z.enum([
  "home",
  "albums",
  "artists",
  "playlists",
  "tracks",
  /** Loads library tags for settings. */
  "settings",
  /** Loads search results for a query. */
  "search",
  /** Now-playing view (player state is returned separately). */
  "now-playing",
  "none",
]);

export type PageView = z.infer<typeof PageViewSchema>;

/** View identifier for a single album, artist, or playlist (`collection:<id>`). */
const CollectionViewSchema = z.templateLiteral([
  "collection:",
  z.string().regex(/^[0-9A-Za-z-]{1,64}$/u),
]);

/** String view identifier passed in query parameters so the server returns only the entities needed by that page. */
export const LibraryViewSchema = z.union([PageViewSchema, CollectionViewSchema]);

export type LibraryView = z.infer<typeof LibraryViewSchema>;

const ListKindSchema = z.enum(LIST_KINDS);

export type ListKind = z.infer<typeof ListKindSchema>;

/** Metadata describing a partial library response scoped to a single view. */
export const LibraryPartSchema = z.object({
  view: LibraryViewSchema,
  /** Total entity counts across the full library. */
  counts: CountsSchema.extend({
    tag: z.int().nonnegative(),
  }),
  /**
   * Total playable track count per included collection, also of artists that are only named. It may exceed the tracks in the response, and
   * playlists come without entries unless the view is of one.
   */
  trackCounts: z.record(z.string(), z.int().nonnegative()),
  /**
   * Total tracks crediting each included artist in any role (directly or via the track's album).
   */
  creditedTrackCounts: z.record(z.string(), z.int().nonnegative()),
  /** Albums of which each included artist is a primary artist, also of those that are only named. */
  albumCounts: z.record(z.string(), z.int().nonnegative()),
  /** Direct album and track counts per tag, included for views that list tags. */
  tagUsage: z
    .record(
      z.string(),
      z.object({
        albums: z.int().nonnegative(),
        tracks: z.int().nonnegative(),
      }),
    )
    .optional(),
  /** Active search query and total match counts across the full library. */
  search: z
    .object({
      query: z.string(),
      counts: CountsSchema,
    })
    .optional(),
  /**
   * How the lists of the page begin: the first `PART_LIST_LENGTH` items of each, in the order in which
   * `/library/list` lists these kinds, or what the search finds of them.
   */
  lists: z
    .array(
      z.object({
        kinds: z.array(ListKindSchema),
        ids: z.array(z.string()),
      }),
    )
    .optional(),
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;

/**
 * Asks for a stretch of a list: everything of one kind in the order that its page shows, or with
 * `q` what a search finds of these kinds, the best matches first.
 */
export const LibraryListRequestSchema = z.object({
  kinds: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(ListKindSchema).min(1).max(LIST_KINDS.length)),
  q: z.string().max(512).optional(),
  /** Lists the tracks of this album, artist or playlist, as its page does, instead of all. */
  in: z.uuid().optional(),
  /** Lists what was changed last first, instead of the order of its page. */
  order: z.literal("recent").optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(LIST_STRETCH_MAX).default(PART_LIST_LENGTH),
});

export interface LibraryListRequest {
  kinds: readonly ListKind[];
  q?: string | undefined;
  in?: string | undefined;
  order?: "recent" | undefined;
  offset: number;
  limit: number;
}

/** Asks for what the page of a view shows. */
export const LibraryPartRequestSchema = z.object({
  view: LibraryViewSchema,
  q: z.string().max(512).optional(),
});

export type LibraryPartRequest = z.infer<typeof LibraryPartRequestSchema>;

/** A stretch of a list, without the entities that it names. */
export const LibraryStretchSchema = z.object({
  /** How many items the whole list has. */
  total: z.int().nonnegative(),
  /** How many items of each kind it has; for a search, of every kind, whichever were asked for. */
  counts: CountsSchema,
  /** The items from `offset` on, in order. */
  ids: z.array(z.string()),
  trackCounts: LibraryPartSchema.shape.trackCounts,
  creditedTrackCounts: LibraryPartSchema.shape.creditedTrackCounts,
  albumCounts: LibraryPartSchema.shape.albumCounts,
});

export type LibraryStretch = z.infer<typeof LibraryStretchSchema>;
