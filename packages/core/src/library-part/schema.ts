import { z } from "zod";

/**
 * Maximum list items included in a partial library response (96 = 8 rows of 12 columns,
 * evenly divisible by 2, 3, 4, 6, and 8 columns).
 */
export const PART_LIST_LENGTH = 96;

/** Maximum tracks included in a partial response for a single collection. */
export const PART_COLLECTION_TRACKS = 300;

/** Additional inputs needed by specific views beyond the library index. */
export interface LibraryViewOptions {
  /** Recently played track IDs (newest first) used by the `home` view. */
  recent?: readonly string[] | undefined;
  /** Search query string used by the `search` view. */
  query?: string | undefined;
}

/** Entity counts by type. */
const CountsSchema = z.object({
  album: z.int().nonnegative(),
  artist: z.int().nonnegative(),
  playlist: z.int().nonnegative(),
  track: z.int().nonnegative(),
});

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

/** Metadata describing a partial library response scoped to a single view. */
export const LibraryPartSchema = z.object({
  view: LibraryViewSchema,
  /** Total entity counts across the full library. */
  counts: CountsSchema,
  /** Total playable track count per included collection (may exceed the tracks present in the partial response). */
  trackCounts: z.record(z.string(), z.int().nonnegative()),
  /**
   * Total tracks crediting each listed artist in any role (directly or via the track's album).
   * Optional for compatibility with older servers.
   */
  creditedTrackCounts: z.record(z.string(), z.int().nonnegative()).optional(),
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
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;
