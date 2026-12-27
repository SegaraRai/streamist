import { integer, real, text, timestamps, type SqlTable } from "./columns.ts";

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
    name: "album_rows",
    internal: true,
    primaryKey: ["id"],
    columns: [
      text("id"),
      text("title"),
      text("sort_title"),
      text("language"),
      text("artist_id"),
      text("release_date"),
      text("release_precision"),
      integer("release_year"),
      text("description"),
      real("integrated_lufs"),
      real("true_peak_dbtp"),
      ...timestamps,
    ],
  },
  {
    name: "album_discs",
    primaryKey: ["album_id", "disc_number"],
    columns: [
      text("album_id", "only discs that were given a title or a catalog number have a row"),
      integer("disc_number"),
      text("title"),
      text("catalog", "catalog number"),
    ],
  },
  {
    name: "album_tags",
    primaryKey: ["album_id", "tag_id"],
    columns: [text("album_id"), text("tag_id"), integer("position", "from 0")],
  },
  {
    name: "track_rows",
    internal: true,
    primaryKey: ["id"],
    indexes: [["album_id"]],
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
      text("lyrics_kind"),
      integer("has_comment"),
      text("source_tags"),
      integer("playable"),
      integer("encoded_byte_size"),
      integer("cue_split"),
      text("cue_sheet_name"),
      text("file_id"),
      text("file_name"),
      text("file_media_type"),
      integer("file_byte_size"),
      text("codec"),
      integer("lossless"),
      integer("sample_rate"),
      integer("bit_depth"),
      integer("channels"),
      integer("bitrate_kbps"),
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
      integer("position", "from 0, across all roles"),
      text("artist_id"),
      text("credited_as", "the name as credited, when it differs from the artist's"),
      text(
        "leading_join",
        "text shown before this credit when it follows another in the artist line (primary and featured) or in its own role, such as ' & ' or ' feat. '; null uses the default for the role",
      ),
      text(
        "role",
        "primary, featured, vocalist (sings without being in the artist line, such as a voice actor), remixer, composer, lyricist, arranger, producer, performer, conductor or other",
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
    columns: [
      text("playlist_id"),
      integer("position", "from 0"),
      text("entry_id"),
      text("track_id"),
    ],
  },
  {
    name: "images",
    primaryKey: ["id"],
    indexes: [["owner_id"]],
    columns: [
      text("id"),
      text("owner_type", "album, artist or playlist"),
      text("owner_id"),
      text(
        "role",
        "artwork: the one shown for its owner; heroBackground: behind an artist's page; null: neither. An owner without artwork has no row with that role",
      ),
      text("name"),
      integer("width", "pixels, like height"),
      integer("height"),
      text("file_name", "the uploaded file; null for a picture embedded in an audio file"),
      text("file_media_type"),
      integer("file_byte_size"),
      ...timestamps,
    ],
  },
  {
    name: "attachments",
    primaryKey: ["id"],
    indexes: [["album_id"]],
    columns: [
      text("id", "get_media_links takes it"),
      text("album_id"),
      text(
        "name",
        "a file kept with the album, such as a rip log or a booklet, with its extension",
      ),
      text("file_media_type"),
      integer("file_byte_size"),
      ...timestamps,
    ],
  },
] as const satisfies readonly SqlTable[];

export type LibrarySqlTableName = (typeof LIBRARY_SQL_TABLES)[number]["name"];

export type LibrarySqlRow = Record<string, string | number | null>;

export type LibrarySqlRows = Partial<Record<LibrarySqlTableName, LibrarySqlRow[]>>;

/** The columns of a table, in the order its rows are written. */
export function librarySqlColumns(table: LibrarySqlTableName): string[] {
  return LIBRARY_SQL_TABLES.find((candidate) => candidate.name === table)!.columns.map(
    (column) => column.name,
  );
}
