import type { Entity } from "@streamist/core/library";

/** The table that holds the entities of each type. */
export const ENTITY_TABLES = {
  artist: "artists",
  tag: "tags",
  source: "sources",
  sourceFile: "source_files",
  album: "albums",
  track: "tracks",
  playlist: "playlists",
  image: "images",
  attachment: "attachments",
  audioVariant: "audio_variants",
  imageVariant: "image_variants",
} as const satisfies Record<Exclude<Entity["entityType"], "user">, string>;

const tables = Object.entries(ENTITY_TABLES);

/** Marks the album that an expression names, unless it is marked already. */
const markAlbum = (albumId: string) => `
      INSERT INTO album_analysis_dirty(album_id)
      SELECT ${albumId} WHERE ${albumId} IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = ${albumId});`;

const measuredAlbum = "(SELECT album_id FROM tracks WHERE id = NEW.track_id)";

/** The credits and tags of an album or a track, one row each, in their order. */
const listsOf = (owner: "album" | "track") => `
  CREATE TABLE ${owner}_credits (
    ${owner}_id TEXT NOT NULL REFERENCES ${owner}s(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    artist_id TEXT NOT NULL REFERENCES artists(id),
    role TEXT NOT NULL,
    credited_as TEXT,
    leading_join TEXT,
    role_label TEXT,
    PRIMARY KEY(${owner}_id, position)
  ) WITHOUT ROWID;
  CREATE TABLE ${owner}_tags (
    ${owner}_id TEXT NOT NULL REFERENCES ${owner}s(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    tag_id TEXT NOT NULL REFERENCES tags(id),
    PRIMARY KEY(${owner}_id, position),
    UNIQUE(${owner}_id, tag_id)
  ) WITHOUT ROWID;`;

/**
 * The tables of what a library holds. Values that only grow in number, such as kinds and roles, are
 * checked by the schemas of the entities and not here, as SQLite cannot change a CHECK.
 */
const TABLES = `
  -- Every entity there is or was. A deleted one leaves its row, so that its ID is not used again,
  -- and nothing in the tables below, whose keys thus only name what exists.
  CREATE TABLE records (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE artists (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    name TEXT NOT NULL,
    sort_name TEXT,
    language TEXT,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE artist_aliases (
    artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(artist_id, position)
  ) WITHOUT ROWID;
  CREATE TABLE tags (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sources (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    kind TEXT NOT NULL,
    filename TEXT,
    created_at TEXT NOT NULL
  );
  -- A picture embedded in an audio file outlives it, so its parent may be gone.
  CREATE TABLE source_files (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    source_id TEXT NOT NULL REFERENCES sources(id),
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    object_key TEXT,
    media_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    sha256 TEXT,
    crc32 INTEGER,
    parent_source_file_id TEXT REFERENCES records(id),
    cue_sheet_file_id TEXT REFERENCES source_files(id) ON DELETE SET NULL
      DEFERRABLE INITIALLY DEFERRED,
    cue_file_index INTEGER,
    cue_file_name TEXT,
    media_info_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE source_file_tags (
    source_file_id TEXT PRIMARY KEY NOT NULL REFERENCES source_files(id) ON DELETE CASCADE,
    tags TEXT NOT NULL
  );
  CREATE TABLE albums (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    title TEXT NOT NULL,
    sort_title TEXT,
    language TEXT,
    description TEXT NOT NULL,
    release_date TEXT,
    release_precision TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE album_discs (
    album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    disc_number INTEGER NOT NULL,
    title TEXT,
    catalog TEXT,
    PRIMARY KEY(album_id, position),
    UNIQUE(album_id, disc_number)
  ) WITHOUT ROWID;
  CREATE TABLE tracks (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    album_id TEXT NOT NULL REFERENCES albums(id),
    source_file_id TEXT NOT NULL REFERENCES source_files(id),
    title TEXT NOT NULL,
    sort_title TEXT,
    language TEXT,
    disc_number INTEGER NOT NULL,
    track_number INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    release_date TEXT,
    release_precision TEXT,
    genre TEXT,
    bpm REAL,
    isrc TEXT,
    cue_range_json TEXT,
    cue_flags_json TEXT NOT NULL,
    pregap_frames INTEGER,
    postgap_frames INTEGER,
    created_at TEXT NOT NULL
  );
  -- Apart from the tracks, since whatever lists tracks leaves them out.
  CREATE TABLE track_texts (
    track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    comment TEXT,
    lyrics TEXT,
    source_tags_json TEXT
  );${listsOf("album")}${listsOf("track")}
  CREATE TABLE playlists (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE playlist_entries (
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position BLOB NOT NULL,
    PRIMARY KEY(playlist_id, id),
    UNIQUE(playlist_id, position)
  );
  -- An image has one owner: triggers keep exactly one of the three set. Queries name it as the
  -- indexes do.
  CREATE TABLE images (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    album_id TEXT REFERENCES albums(id),
    artist_id TEXT REFERENCES artists(id),
    playlist_id TEXT REFERENCES playlists(id),
    source_file_id TEXT NOT NULL REFERENCES source_files(id),
    name TEXT NOT NULL,
    role TEXT,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    palette_json TEXT NOT NULL,
    placeholder TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    album_id TEXT NOT NULL REFERENCES albums(id),
    source_file_id TEXT NOT NULL UNIQUE REFERENCES source_files(id),
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE audio_variants (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    format TEXT NOT NULL,
    object_key TEXT NOT NULL,
    media_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    sha256 TEXT NOT NULL,
    crc32 INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE image_variants (
    id TEXT PRIMARY KEY NOT NULL REFERENCES records(id),
    image_id TEXT NOT NULL REFERENCES images(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    format TEXT NOT NULL,
    object_key TEXT NOT NULL,
    media_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    sha256 TEXT NOT NULL,
    crc32 INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  -- Audio analysis is measured, not edited. Every track has one, stored before the track it measures
  -- and kept while the track is in the trash.
  CREATE TABLE track_analysis (
    track_id TEXT PRIMARY KEY NOT NULL REFERENCES records(id) DEFERRABLE INITIALLY DEFERRED,
    algorithm TEXT NOT NULL,
    integrated_lufs REAL,
    true_peak_dbtp REAL,
    loudness_range_lu REAL,
    audible_start_ms INTEGER,
    audible_end_ms INTEGER,
    mono INTEGER NOT NULL CHECK (mono IN (0, 1)),
    loudness_histogram TEXT NOT NULL,
    analysis TEXT NOT NULL,
    measured_at INTEGER NOT NULL
  );
  -- Album values derive from their tracks: triggers mark an album whenever its tracks or their
  -- analysis may have changed, and readers recompute the marked albums.
  CREATE TABLE album_analysis (
    album_id TEXT PRIMARY KEY NOT NULL,
    integrated_lufs REAL,
    true_peak_dbtp REAL,
    track_count INTEGER NOT NULL CHECK (track_count >= 0),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE album_analysis_dirty (album_id TEXT PRIMARY KEY NOT NULL);
`;

const INDEXES = `
  CREATE INDEX records_live ON records(type, deleted);
  CREATE INDEX source_files_source ON source_files(source_id);
  CREATE INDEX source_files_object ON source_files(object_key);
  CREATE INDEX source_files_cue_sheet ON source_files(cue_sheet_file_id);
  -- These two follow the order in which pages list albums and tracks.
  CREATE INDEX albums_listed ON albums(created_at, id);
  CREATE INDEX tracks_listed ON tracks(album_id, disc_number, track_number, id);
  CREATE INDEX tracks_source_file ON tracks(source_file_id);
  CREATE INDEX album_credits_artist ON album_credits(artist_id);
  CREATE INDEX track_credits_artist ON track_credits(artist_id);
  CREATE INDEX album_tags_tag ON album_tags(tag_id);
  CREATE INDEX track_tags_tag ON track_tags(tag_id);
  CREATE INDEX playlist_entries_track ON playlist_entries(track_id);
  CREATE INDEX images_album ON images(album_id);
  CREATE INDEX images_artist ON images(artist_id);
  CREATE INDEX images_playlist ON images(playlist_id);
  CREATE INDEX images_source_file ON images(source_file_id);
  CREATE UNIQUE INDEX images_role ON images(COALESCE(album_id, artist_id, playlist_id), role)
    WHERE role IS NOT NULL;
  CREATE INDEX images_owner ON images(COALESCE(album_id, artist_id, playlist_id));
  CREATE INDEX attachments_album ON attachments(album_id);
  CREATE INDEX audio_variants_track ON audio_variants(track_id, purpose, id);
  CREATE INDEX audio_variants_object ON audio_variants(object_key);
  CREATE INDEX image_variants_image ON image_variants(image_id, width);
  CREATE INDEX image_variants_object ON image_variants(object_key);
`;

// An upsert fires these triggers under its own conflict policy, which would override an OR IGNORE
// here, so they skip the albums that are already marked.
const TRIGGERS = `
  CREATE TRIGGER album_analysis_track_inserted AFTER INSERT ON tracks
  BEGIN${markAlbum("NEW.album_id")}
  END;
  CREATE TRIGGER album_analysis_track_updated AFTER UPDATE ON tracks
  BEGIN${markAlbum("OLD.album_id")}${markAlbum("NEW.album_id")}
  END;
  CREATE TRIGGER album_analysis_track_deleted AFTER DELETE ON tracks
  BEGIN${markAlbum("OLD.album_id")}
  END;
  CREATE TRIGGER album_analysis_measured AFTER INSERT ON track_analysis
  BEGIN${markAlbum(measuredAlbum)}
  END;
  CREATE TRIGGER album_analysis_remeasured AFTER UPDATE ON track_analysis
  BEGIN${markAlbum(measuredAlbum)}
  END;
`;

/** SQL predicate matching an image row that violates single-owner or heroBackground rules. */
const misownedImage = (image: string) =>
  `(${image}.album_id IS NOT NULL) + (${image}.artist_id IS NOT NULL) + (${image}.playlist_id IS NOT NULL) <> 1
      OR (${image}.role = 'heroBackground' AND ${image}.artist_id IS NULL)`;

/** SQL predicate matching a type-table row that has no corresponding live entry in `records`. */
const unrecorded = (type: string, row: string) =>
  `NOT EXISTS (
      SELECT 1 FROM records WHERE id = ${row}.id AND type = '${type}' AND deleted = 0
    )`;

/**
 * Integrity guard triggers enforcing that every live record has a valid type-table row and valid
 * image ownership. Implemented as triggers rather than CHECK constraints so future migrations can
 * update ownership rules without rebuilding tables.
 */
const GUARDS = `
  CREATE TRIGGER images_owner_inserted BEFORE INSERT ON images WHEN ${misownedImage("NEW")}
  BEGIN SELECT RAISE(ABORT, 'an image has one owner, and only an artist a hero background'); END;
  CREATE TRIGGER images_owner_updated
  BEFORE UPDATE OF album_id, artist_id, playlist_id, role ON images WHEN ${misownedImage("NEW")}
  BEGIN SELECT RAISE(ABORT, 'an image has one owner, and only an artist a hero background'); END;
${tables
  .map(
    ([type, table]) => `
  CREATE TRIGGER ${table}_recorded BEFORE INSERT ON ${table} WHEN ${unrecorded(type, "NEW")}
  BEGIN SELECT RAISE(ABORT, 'a row of ${table} has no record'); END;
  CREATE TRIGGER ${table}_deleted AFTER DELETE ON ${table}
  BEGIN UPDATE records SET deleted = 1 WHERE id = OLD.id AND deleted = 0; END;`,
  )
  .join("")}
`;

/**
 * Validation queries detecting rows that violate trigger invariants (e.g., after restoring a
 * backup). Kept as separate queries to stay within Durable Object SQL join limits.
 */
export const INCONSISTENCIES: readonly string[] = [
  `SELECT id FROM images WHERE ${misownedImage("images")}`,
  `SELECT id FROM records WHERE deleted = 0
    AND type NOT IN (${tables.map(([type]) => `'${type}'`).join(", ")})`,
  ...tables.flatMap(([type, table]) => [
    `SELECT id FROM ${table} WHERE ${unrecorded(type, table)}`,
    `SELECT id FROM records WHERE type = '${type}' AND deleted = 0 AND id NOT IN (SELECT id FROM ${table})`,
  ]),
];

/** The tables of what a library holds, with the triggers that keep them consistent. */
export const RELATIONAL_SCHEMA = `${TABLES}${INDEXES}${TRIGGERS}${GUARDS}`;
