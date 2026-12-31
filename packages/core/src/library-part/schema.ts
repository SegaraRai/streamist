import { z } from "zod";

import { ListOrderSchema, type ListOrder } from "./list-order.ts";

/**
 * Maximum list items included in a partial library response (96 = 8 rows of 12 columns,
 * evenly divisible by 2, 3, 4, 6, and 8 columns).
 */
export const PART_LIST_LENGTH = 96;

/** Maximum tracks included in a partial response for a single collection. */
export const PART_COLLECTION_TRACKS = 300;

/** Maximum number of items returned by a single paginated list request. */
export const LIST_STRETCH_MAX = 500;

/** Entity kinds supported by list and search queries. */
export const LIST_KINDS = ["album", "artist", "playlist", "track"] as const;

/** Additional inputs needed by specific views beyond the library index. */
export interface LibraryViewOptions {
  /** Recently played track IDs (newest first) used by the `home` view. */
  recent?: readonly string[] | undefined;
  /** Search query string used by the `search` view. */
  query?: string | undefined;
  /** Order of the list on the `albums` and `playlists` views. */
  order?: ListOrder | undefined;
}

/** Item counts per list/search entity kind. */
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
   * Total playable track count per included collection, including referenced-only artists. May
   * exceed the tracks in the response, and playlist entries are omitted unless viewing that specific playlist.
   */
  trackCounts: z.record(z.string(), z.int().nonnegative()),
  /**
   * Total tracks crediting each included artist in any role (directly or via the track's album).
   */
  creditedTrackCounts: z.record(z.string(), z.int().nonnegative()),
  /** Primary album count per included artist, including referenced-only artists. */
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
   * Initial page slices: the first `PART_LIST_LENGTH` item IDs for each list on the page, in
   * `/library/list` order or search relevance order.
   */
  lists: z
    .array(
      z.object({
        kinds: z.array(ListKindSchema),
        order: ListOrderSchema.optional(),
        ids: z.array(z.string()),
      }),
    )
    .optional(),
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;

/**
 * Request for a paginated slice of a list: all items of a kind in default page order, or search
 * matches for `q` ordered by relevance.
 */
export const LibraryListRequestSchema = z.object({
  kinds: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(ListKindSchema).min(1).max(LIST_KINDS.length)),
  q: z.string().max(512).optional(),
  /** Restricts results to tracks belonging to the specified album, artist, or playlist in its default order. */
  in: z.uuid().optional(),
  /** Lists in this order instead of the default page order. Search results ignore it. */
  order: ListOrderSchema.optional(),
  /** Shuffles all items of each kind by this text instead of sorting them; see `shuffledBySeed`. */
  seed: z.string().min(1).max(200).optional(),
  /** With `seed`, leaves out albums added at this time or later. */
  before: z.iso.datetime().optional(),
  /** With `before`, also leaves out this many of the newest albums added before that time. */
  skipNewest: z.coerce.number().int().nonnegative().default(0),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(LIST_STRETCH_MAX).default(PART_LIST_LENGTH),
});

export interface LibraryListRequest {
  kinds: readonly ListKind[];
  q?: string | undefined;
  in?: string | undefined;
  order?: ListOrder | undefined;
  seed?: string | undefined;
  before?: string | undefined;
  skipNewest?: number | undefined;
  offset: number;
  limit: number;
}

/** Request for the partial library data needed by a page view. */
export const LibraryPartRequestSchema = z.object({
  view: LibraryViewSchema,
  q: z.string().max(512).optional(),
  order: ListOrderSchema.optional(),
});

export type LibraryPartRequest = z.infer<typeof LibraryPartRequestSchema>;

/** Paginated slice of a list containing IDs and counts without the full entity objects. */
export const LibraryStretchSchema = z.object({
  /** Total number of items in the list. */
  total: z.int().nonnegative(),
  /** Item counts by kind; for search queries, includes counts for all kinds regardless of the requested filter. */
  counts: CountsSchema,
  /** The items from `offset` on, in order. */
  ids: z.array(z.string()),
  trackCounts: LibraryPartSchema.shape.trackCounts,
  creditedTrackCounts: LibraryPartSchema.shape.creditedTrackCounts,
  albumCounts: LibraryPartSchema.shape.albumCounts,
});

export type LibraryStretch = z.infer<typeof LibraryStretchSchema>;
