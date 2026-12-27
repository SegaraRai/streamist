import { z } from "zod";

import { apiResult } from "../api/api.ts";
import { LIBRARY_QUERY_MAX_LENGTH } from "./statement.ts";

/** Maximum rows returned per query; `truncated` is set to true when additional rows exist. */
export const LIBRARY_QUERY_MAX_ROWS = 1_000;

/** Maps query column names (`track_id`, `album_id`, etc.) to their entity kinds. */
export function libraryQueryIdColumns(
  columns: readonly string[],
): { column: string; kind: "track" | "album" | "artist" | "playlist" | "tag" }[] {
  const kinds = {
    track_id: "track",
    album_id: "album",
    artist_id: "artist",
    playlist_id: "playlist",
    tag_id: "tag",
  } as const;
  return columns.flatMap((column) => {
    const kind = kinds[column.toLowerCase() as keyof typeof kinds];
    return kind ? [{ column, kind }] : [];
  });
}

export const LibraryQueryRequestSchema = z.object({
  sql: z.string().min(1).max(LIBRARY_QUERY_MAX_LENGTH),
});

export const LibraryQueryResultSchema = z.object({
  /** Library revision reflected by the queried SQL tables. */
  revision: z.int().nonnegative(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
  idColumns: z.array(
    z.object({
      column: z.string(),
      kind: z.enum(["track", "album", "artist", "playlist", "tag"]),
    }),
  ),
  /** True if the query produced more rows than `LIBRARY_QUERY_MAX_ROWS`. */
  truncated: z.boolean(),
});

export const LibraryQueryResponseSchema = apiResult(LibraryQueryResultSchema);

export type LibraryQueryResult = z.infer<typeof LibraryQueryResultSchema>;
