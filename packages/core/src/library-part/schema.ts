import { z } from "zod";

/**
 * Items of a list that a part holds, and that a grid draws before it knows its size: eight rows of
 * a large screen's twelve columns, and whole rows of two, three, four, six and eight.
 */
export const PART_LIST_LENGTH = 96;

/** Tracks of one collection that a part holds at most. */
export const PART_COLLECTION_TRACKS = 300;

/** The longest query that the server searches for a page it renders. */
export const PART_QUERY_LENGTH = 512;

/** The pages that show something of the library of their own, and `none` for the others. */
const PageViewSchema = z.enum([
  "home",
  "albums",
  "artists",
  "playlists",
  "tracks",
  /** Lists the tags. */
  "settings",
  /** Answers a query. */
  "search",
  /** Shows the player with the words of its track. */
  "now-playing",
  "none",
]);

export type PageView = z.infer<typeof PageViewSchema>;

/** The page of an album, an artist or a playlist. */
const CollectionViewSchema = z.templateLiteral([
  "collection:",
  z.string().regex(/^[0-9A-Za-z-]{1,64}$/u),
]);

/**
 * What a page shows of the library, for which the server reads no more than it renders. It is a
 * string, as it travels in a query.
 */
export const LibraryViewSchema = z.union([PageViewSchema, CollectionViewSchema]);

export type LibraryView = z.infer<typeof LibraryViewSchema>;

/** Says that a library answer holds only what one view shows. */
export const LibraryPartSchema = z.object({
  view: LibraryViewSchema,
  /** How much the whole library holds. */
  counts: z.object({
    album: z.int().nonnegative(),
    artist: z.int().nonnegative(),
    playlist: z.int().nonnegative(),
    track: z.int().nonnegative(),
  }),
  /** How many tracks each listed collection has, whose tracks the part may leave out. */
  trackCounts: z.record(z.string(), z.int().nonnegative()),
  /**
   * How many tracks credit each listed artist in any role, on themselves or on their album. An
   * instance older than the app leaves it out.
   */
  creditedTrackCounts: z.record(z.string(), z.int().nonnegative()).optional(),
  /** How many albums and tracks carry each tag directly, where the view lists the tags. */
  tagUsage: z
    .record(
      z.string(),
      z.object({
        albums: z.int().nonnegative(),
        tracks: z.int().nonnegative(),
      }),
    )
    .optional(),
  /** What was searched, and how much of the whole library matches it. */
  search: z
    .object({
      query: z.string(),
      collections: z.int().nonnegative(),
      tracks: z.int().nonnegative(),
    })
    .optional(),
});

export type LibraryPart = z.infer<typeof LibraryPartSchema>;

/** What a view shows besides the library itself. */
export interface LibraryViewOptions {
  /** Tracks played last, newest first, which `home` offers to resume. */
  recent?: readonly string[] | undefined;
  /** What `search` looks for. */
  query?: string | undefined;
}
