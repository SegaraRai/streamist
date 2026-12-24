import { z } from "zod";

import { apiResult } from "./api.ts";
import { primaryArtistId } from "./credits.ts";
import type { PublicLibraryEntity } from "./public-library.ts";

/**
 * The library as SQL tables, for read-only queries by agents and for exports. The tables hold
 * only what the public snapshot holds, so they show exactly what the caller's profile sees.
 * Values that depend on another record, such as a track's release date inherited from its album
 * or the tags it inherits, come from the views, so a change to one record rewrites only its rows.
 */

/**
 * Bumped when {@link librarySqlRows} fills the same columns differently. A changed table or view
 * needs no bump: {@link librarySqlVersion} covers it.
 */
const LIBRARY_SQL_ROWS_VERSION = 1;

type SqlType = "TEXT" | "INTEGER" | "REAL";

interface SqlColumn {
  name: string;
  type: SqlType;
  /** What the column holds, for the people and agents who write queries. */
  doc?: string;
}

interface SqlTable {
  name: string;
  columns: readonly SqlColumn[];
  primaryKey: readonly string[];
  /** Hidden from the schema agents read: a view shows it. */
  internal?: true;
}

const text = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "TEXT",
  ...(doc && { doc }),
});
const integer = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "INTEGER",
  ...(doc && { doc }),
});
const real = (name: string, doc?: string): SqlColumn => ({
  name,
  type: "REAL",
  ...(doc && { doc }),
});

const timestamps = [text("created_at", "ISO 8601"), text("updated_at", "ISO 8601")];

export const LIBRARY_SQL_TABLES = [
  {
    name: "artists",
    primaryKey: ["id"],
    columns: [
      text("id"),
      text("name"),
      text("sort_name"),
      text("language", "BCP 47 language of the name, where the user set one"),
      text("aliases", "JSON array of other names; read with json_each(aliases)"),
      text("description"),
      ...timestamps,
    ],
  },
  {
    name: "albums",
    primaryKey: ["id"],
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text("language", "BCP 47 language of the titles, where the user set one"),
      text("artist_id", "the first primary artist; all artists are in credits"),
      text("release_date", "YYYY-MM-DD; parts beyond release_precision are the first"),
      text("release_precision", "year, month or day"),
      integer("release_year"),
      text("description"),
      integer("disc_count"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      ...timestamps,
    ],
  },
  {
    name: "album_tags",
    primaryKey: ["album_id", "tag_id"],
    columns: [text("album_id"), text("tag_id"), integer("position")],
  },
  {
    name: "track_rows",
    internal: true,
    primaryKey: ["id"],
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text("own_language"),
      text("album_id"),
      text("artist_id"),
      integer("disc_number"),
      integer("track_number"),
      integer("duration_ms"),
      text("own_release_date"),
      text("own_release_precision"),
      text("genre"),
      real("bpm"),
      text("isrc"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      real("loudness_range_lu"),
      integer("mono"),
      text("file_name"),
      text("file_media_type"),
      integer("file_byte_size"),
      ...timestamps,
    ],
  },
  {
    name: "track_tag_rows",
    internal: true,
    primaryKey: ["track_id", "tag_id"],
    columns: [text("track_id"), text("tag_id"), integer("position")],
  },
  {
    name: "credits",
    primaryKey: ["subject_id", "position"],
    columns: [
      text("subject_type", "album or track"),
      text("subject_id"),
      integer("position"),
      text("artist_id"),
      text("credited_as", "the name as credited, when it differs from the artist's"),
      text(
        "role",
        "primary, featured, remixer, composer, lyricist, arranger, producer, performer, conductor or other",
      ),
      text("role_label", "the role in the user's words"),
    ],
  },
  {
    name: "tags",
    primaryKey: ["id"],
    columns: [text("id"), text("name"), ...timestamps],
  },
  {
    name: "playlists",
    primaryKey: ["id"],
    columns: [
      text("id"),
      text("title"),
      text("description"),
      integer("track_count"),
      ...timestamps,
    ],
  },
  {
    name: "playlist_entries",
    primaryKey: ["playlist_id", "position"],
    columns: [text("playlist_id"), integer("position"), text("entry_id"), text("track_id")],
  },
] as const satisfies readonly SqlTable[];

interface SqlView {
  name: string;
  select: string;
  columns: readonly SqlColumn[];
}

export const LIBRARY_SQL_VIEWS: readonly SqlView[] = [
  {
    name: "tracks",
    select: `SELECT t.id, t.title, t.sort_title, COALESCE(t.own_language, a.language) AS language,
        t.album_id, t.artist_id, t.disc_number,
        t.track_number, t.duration_ms,
        COALESCE(t.own_release_date, a.release_date) AS release_date,
        CASE WHEN t.own_release_date IS NULL THEN a.release_precision
          ELSE t.own_release_precision END AS release_precision,
        CAST(substr(COALESCE(t.own_release_date, a.release_date), 1, 4) AS INTEGER) AS release_year,
        t.own_release_date IS NULL AS release_date_from_album,
        t.genre, t.bpm, t.isrc, t.integrated_lufs, t.true_peak_dbtp, t.loudness_range_lu, t.mono,
        t.file_name, t.file_media_type, t.file_byte_size, t.created_at, t.updated_at
      FROM track_rows t LEFT JOIN albums a ON a.id = t.album_id`,
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text("language", "BCP 47 language of the title: the track's own, else its album's"),
      text("album_id"),
      text("artist_id", "the first primary artist; all artists are in credits"),
      integer("disc_number"),
      integer("track_number"),
      integer("duration_ms"),
      text("release_date", "the track's own, else its album's"),
      text("release_precision"),
      integer("release_year"),
      integer("release_date_from_album", "1 when release_date is the album's"),
      text("genre"),
      real("bpm"),
      text("isrc"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      real("loudness_range_lu"),
      integer("mono", "1 for a mono recording"),
      text("file_name", "the uploaded file"),
      text("file_media_type"),
      integer("file_byte_size"),
      ...timestamps,
    ],
  },
  {
    name: "track_tags",
    select: `SELECT track_id, tag_id, 0 AS inherited FROM track_tag_rows
      UNION ALL
      SELECT t.id, at.tag_id, 1 FROM track_rows t JOIN album_tags at ON at.album_id = t.album_id
        WHERE NOT EXISTS (
          SELECT 1 FROM track_tag_rows own WHERE own.track_id = t.id AND own.tag_id = at.tag_id
        )`,
    columns: [
      text("track_id"),
      text("tag_id"),
      integer("inherited", "1 when the track has the tag through its album"),
    ],
  },
];

export type LibrarySqlTableName = (typeof LIBRARY_SQL_TABLES)[number]["name"];
export type LibrarySqlRow = Record<string, string | number | null>;
export type LibrarySqlRows = Partial<Record<LibrarySqlTableName, LibrarySqlRow[]>>;

/** The statements that create the tables and views. */
export function librarySqlSchema(): string[] {
  return [
    ...LIBRARY_SQL_TABLES.map(
      (table) =>
        `CREATE TABLE ${table.name} (${table.columns
          .map((column) => `${column.name} ${column.type}`)
          .join(", ")}, PRIMARY KEY (${table.primaryKey.join(", ")})) WITHOUT ROWID`,
    ),
    ...LIBRARY_SQL_VIEWS.map((view) => `CREATE VIEW ${view.name} AS ${view.select}`),
  ];
}

/**
 * What a copy of the tables was built as: a copy of another version is built again. It comes from
 * the statements themselves, so a table cannot change while existing copies keep their old one.
 */
export function librarySqlVersion(): string {
  return fingerprint(JSON.stringify([LIBRARY_SQL_ROWS_VERSION, librarySqlSchema()]));
}

/** The names of the tables and views a query reads. */
export function librarySqlTableNames(): string[] {
  return librarySqlSchemaInfo().map(({ name }) => name);
}

/** The tables and views a query reads, with each column's type and meaning. */
export function librarySqlSchemaInfo(): {
  name: string;
  kind: "table" | "view";
  columns: { name: string; type: SqlType; description?: string }[];
}[] {
  const columns = (list: readonly SqlColumn[]) =>
    list.map((column) => ({
      name: column.name,
      type: column.type,
      ...(column.doc && { description: column.doc }),
    }));
  return [
    ...LIBRARY_SQL_TABLES.filter((table) => !("internal" in table)).map((table) => ({
      name: table.name,
      kind: "table" as const,
      columns: columns(table.columns),
    })),
    ...LIBRARY_SQL_VIEWS.map((view) => ({
      name: view.name,
      kind: "view" as const,
      columns: columns(view.columns),
    })),
  ];
}

/** The tables and views a query reads, described for whoever writes it. */
export function librarySqlSchemaDescription(): string {
  const describe = (name: string, columns: readonly SqlColumn[]) =>
    `${name}(${columns.map((column) => (column.doc ? `${column.name}: ${column.doc}` : column.name)).join(", ")})`;
  return [
    ...LIBRARY_SQL_TABLES.filter((table) => !("internal" in table)).map((table) =>
      describe(table.name, table.columns),
    ),
    ...LIBRARY_SQL_VIEWS.map((view) => describe(view.name, view.columns)),
  ].join("\n");
}

/** The columns of a table, in the order its rows are written. */
export function librarySqlColumns(table: LibrarySqlTableName): string[] {
  return LIBRARY_SQL_TABLES.find((candidate) => candidate.name === table)!.columns.map(
    (column) => column.name,
  );
}

/**
 * The tables that hold a record's rows, each with the column that names the record. Replacing a
 * record deletes its rows in each of them and writes the new ones.
 */
export const LIBRARY_SQL_OWNED: Partial<
  Record<PublicLibraryEntity["entityType"], readonly { table: LibrarySqlTableName; key: string }[]>
> = {
  artist: [{ table: "artists", key: "id" }],
  album: [
    { table: "albums", key: "id" },
    { table: "album_tags", key: "album_id" },
    { table: "credits", key: "subject_id" },
  ],
  track: [
    { table: "track_rows", key: "id" },
    { table: "track_tag_rows", key: "track_id" },
    { table: "credits", key: "subject_id" },
  ],
  tag: [{ table: "tags", key: "id" }],
  playlist: [
    { table: "playlists", key: "id" },
    { table: "playlist_entries", key: "playlist_id" },
  ],
};

function credits(
  subjectType: "album" | "track",
  subjectId: string,
  list: readonly {
    artistId: string;
    creditedAs: string | null;
    role: string;
    roleLabel: string | null;
  }[],
): LibrarySqlRow[] {
  return list.map((credit, position) => ({
    subject_type: subjectType,
    subject_id: subjectId,
    position,
    artist_id: credit.artistId,
    credited_as: credit.creditedAs,
    role: credit.role,
    role_label: credit.roleLabel,
  }));
}

const year = (date: string | null | undefined) => (date ? Number(date.slice(0, 4)) : null);
const bool = (value: boolean) => (value ? 1 : 0);

/** A record's rows in the tables of {@link LIBRARY_SQL_OWNED}; images have none. */
export function librarySqlRows(entity: PublicLibraryEntity): LibrarySqlRows {
  const stamps = { created_at: entity.createdAt, updated_at: entity.updatedAt };
  switch (entity.entityType) {
    case "artist":
      return {
        artists: [
          {
            id: entity.id,
            name: entity.name,
            sort_name: entity.sortName,
            language: entity.language,
            aliases: JSON.stringify(entity.aliases),
            description: entity.description,
            ...stamps,
          },
        ],
      };
    case "album":
      return {
        albums: [
          {
            id: entity.id,
            title: entity.title,
            sort_title: entity.sortTitle,
            language: entity.language,
            artist_id: primaryArtistId(entity.credits),
            release_date: entity.releaseDate?.value ?? null,
            release_precision: entity.releaseDate?.precision ?? null,
            release_year: year(entity.releaseDate?.value),
            description: entity.description,
            disc_count: entity.discs.length,
            integrated_lufs: entity.analysis.integratedLufs ?? null,
            true_peak_dbtp: entity.analysis.truePeakDbtp ?? null,
            ...stamps,
          },
        ],
        album_tags: entity.tagIds.map((tagId, position) => ({
          album_id: entity.id,
          tag_id: tagId,
          position,
        })),
        credits: credits("album", entity.id, entity.credits),
      };
    case "track":
      return {
        track_rows: [
          {
            id: entity.id,
            title: entity.title,
            sort_title: entity.sortTitle,
            own_language: entity.language,
            album_id: entity.albumId,
            artist_id: primaryArtistId(entity.credits),
            disc_number: entity.discNumber,
            track_number: entity.trackNumber,
            duration_ms: entity.durationMs,
            own_release_date: entity.releaseDate?.value ?? null,
            own_release_precision: entity.releaseDate?.precision ?? null,
            genre: entity.genre,
            bpm: entity.bpm,
            isrc: entity.isrc,
            integrated_lufs: entity.analysis.integratedLufs ?? null,
            true_peak_dbtp: entity.analysis.truePeakDbtp ?? null,
            loudness_range_lu: entity.analysis.loudnessRangeLu ?? null,
            mono: bool(entity.analysis.mono),
            file_name: entity.sourceFile?.filename ?? null,
            file_media_type: entity.sourceFile?.mediaType ?? null,
            file_byte_size: entity.sourceFile?.byteSize ?? null,
            ...stamps,
          },
        ],
        track_tag_rows: entity.tagIds.map((tagId, position) => ({
          track_id: entity.id,
          tag_id: tagId,
          position,
        })),
        credits: credits("track", entity.id, entity.credits),
      };
    case "tag":
      return { tags: [{ id: entity.id, name: entity.name, ...stamps }] };
    case "playlist":
      return {
        playlists: [
          {
            id: entity.id,
            title: entity.title,
            description: entity.description,
            track_count: entity.entries.length,
            ...stamps,
          },
        ],
        playlist_entries: entity.entries.map((entry, position) => ({
          playlist_id: entity.id,
          position,
          entry_id: entry.id,
          track_id: entry.trackId,
        })),
      };
    default:
      // Images have no table.
      return {};
  }
}

/** A short fingerprint of a record's rows: a record whose rows are unchanged is not rewritten. */
export function librarySqlFingerprint(rows: LibrarySqlRows): string {
  return fingerprint(JSON.stringify(rows));
}

function fingerprint(value: string): string {
  // Two 32-bit FNV-1a hashes with different offsets: collisions are not a security concern here.
  let first = 0x811c9dc5;
  let second = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x01000193) ^ (second >>> 15);
  }
  return (first >>> 0).toString(16).padStart(8, "0") + (second >>> 0).toString(16).padStart(8, "0");
}

export const LIBRARY_QUERY_MAX_LENGTH = 10_000;
/** The rows a query answers with at most; it reports that more exist. */
export const LIBRARY_QUERY_MAX_ROWS = 1_000;

/**
 * Why a query cannot run, or null: it must be one SELECT or WITH statement that only reads.
 * A WITH statement can end in INSERT, UPDATE or DELETE, so words that write are refused too.
 * Anything that still writes is rolled back; the platform refuses PRAGMA query_only, so this check
 * and that rollback are the two guards.
 */
export function libraryQueryError(sql: string): string | null {
  if (sql.length > LIBRARY_QUERY_MAX_LENGTH) {
    return `The query is longer than ${String(LIBRARY_QUERY_MAX_LENGTH)} characters.`;
  }
  let index = 0;
  let firstWord: string | null = null;
  let writes = false;
  let ended = false;
  while (index < sql.length) {
    const char = sql[index]!;
    const next = sql[index + 1];
    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end === -1) {
        return "A comment is not closed.";
      }
      index = end + 2;
      continue;
    }
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (ended) {
      return "Send one statement at a time.";
    }
    if (char === ";") {
      ended = true;
      index += 1;
      continue;
    }
    const closing = { "'": "'", '"': '"', "`": "`", "[": "]" }[char];
    if (closing) {
      firstWord ??= "";
      let end = index + 1;
      for (;;) {
        end = sql.indexOf(closing, end);
        if (end === -1) {
          return "A quoted string or name is not closed.";
        }
        // A doubled quote stands for itself inside the quotes.
        if (closing !== "]" && sql[end + 1] === closing) {
          end += 2;
          continue;
        }
        break;
      }
      index = end + 1;
      continue;
    }
    const word = /^[a-z_][a-z0-9_$]*/iu.exec(sql.slice(index))?.[0];
    if (word) {
      const upper = word.toUpperCase();
      firstWord ??= upper;
      const rest = sql.slice(index + word.length);
      // REPLACE is also a function; only REPLACE INTO writes.
      if (
        WRITING_WORDS.has(upper) &&
        (upper !== "REPLACE" || /^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)*INTO\b/iu.test(rest))
      ) {
        writes = true;
      }
      index += word.length;
      continue;
    }
    firstWord ??= "";
    index += 1;
  }
  if (firstWord === null) {
    return "The query is empty.";
  }
  if (firstWord !== "SELECT" && firstWord !== "WITH") {
    return "Only a SELECT or WITH statement can run.";
  }
  if (writes) {
    return "The query can only read.";
  }
  return null;
}

/** Words outside quotes and comments that only a statement that writes or changes the schema uses. */
const WRITING_WORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "CREATE",
  "DROP",
  "ALTER",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
]);

/** The kind of record an ID column names, by its name: alias IDs as track_id, album_id… */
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
  /** The library revision the tables were up to date with. */
  revision: z.int().nonnegative(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
  idColumns: z.array(
    z.object({
      column: z.string(),
      kind: z.enum(["track", "album", "artist", "playlist", "tag"]),
    }),
  ),
  /** More rows exist than the answer holds. */
  truncated: z.boolean(),
});

export const LibraryQueryResponseSchema = apiResult(LibraryQueryResultSchema);

export type LibraryQueryResult = z.infer<typeof LibraryQueryResultSchema>;
