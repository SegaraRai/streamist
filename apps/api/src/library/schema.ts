import { ORDERED_RELATIONS_SCHEMA } from "../sync/ordered-relations.ts";

/** Marks the album `albumId` names, unless it names none or the album is marked already. */
const markAlbum = (albumId: string) => `
    INSERT INTO album_analysis_dirty(album_id)
    SELECT ${albumId} WHERE ${albumId} IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = ${albumId});`;

const measuredAlbum =
  "(SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id)";

/** The library database of the first release; later changes to it are migrations in `store.ts`. */
export const LIBRARY_SCHEMA = `
  CREATE TABLE library_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO library_state(singleton, revision, created_at, updated_at)
  VALUES (1, 0, unixepoch('subsec') * 1000, unixepoch('subsec') * 1000);

  -- Images, source files and variants keep their values in tables of their own.
  CREATE TABLE entities (
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(entity_type, entity_id),
    CHECK (
      (entity_type IN ('image', 'sourceFile', 'audioVariant', 'imageVariant')
        AND payload IS NULL) OR
      (entity_type NOT IN ('image', 'sourceFile', 'audioVariant', 'imageVariant')
        AND payload IS NOT NULL AND json_valid(payload))
    )
  );
  CREATE INDEX entities_revision ON entities(revision);
  CREATE INDEX tracks_by_album
    ON entities(json_extract(payload, '$.albumId'))
    WHERE entity_type = 'track' AND deleted = 0;
  CREATE INDEX IF NOT EXISTS tracks_by_source_file
    ON entities(json_extract(payload, '$.sourceFileId'))
    WHERE entity_type = 'track' AND deleted = 0;

  CREATE TABLE sync_events (
    revision INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE,
    mutation_id TEXT,
    operation TEXT NOT NULL,
    occurred_at TEXT NOT NULL
  );
  CREATE TABLE mutation_receipts (
    mutation_id TEXT PRIMARY KEY,
    receipt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX mutation_receipts_created ON mutation_receipts(created_at);
  CREATE TABLE migration_batches (
    batch_id TEXT PRIMARY KEY,
    start_revision INTEGER NOT NULL,
    end_revision INTEGER NOT NULL,
    entity_count INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  );
  ${ORDERED_RELATIONS_SCHEMA}

  CREATE TABLE jobs (
    job_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    command TEXT NOT NULL,
    status TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX jobs_status ON jobs(status);
  CREATE TABLE job_items (
    item_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX job_items_job ON job_items(job_id);
  CREATE INDEX job_items_lease ON job_items(status, lease_expires_at);
  CREATE TABLE job_commands (
    item_id TEXT PRIMARY KEY REFERENCES job_items(item_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    command TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE
  );
  CREATE INDEX job_commands_job ON job_commands(job_id);
  CREATE TABLE artifacts (
    artifact_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    status TEXT NOT NULL,
    object_key TEXT,
    checksum TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE deletion_outbox (
    object_key TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    completed_at INTEGER,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    last_error TEXT
  );

  -- ZIP archives record the CRC-32. The transcoder measures what it reads and the Worker the
  -- rest, so a file is missing it only until its source is processed.
  CREATE TABLE media_blobs (
    object_key TEXT PRIMARY KEY,
    media_type TEXT NOT NULL CHECK (length(trim(media_type)) BETWEEN 1 AND 255),
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    sha256 TEXT CHECK (
      sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')
    ),
    created_at TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    crc32 INTEGER CHECK (crc32 IS NULL OR crc32 BETWEEN 0 AND 4294967295)
  );
  CREATE TABLE source_files (
    source_file_entity_type TEXT NOT NULL DEFAULT 'sourceFile'
      CHECK (source_file_entity_type = 'sourceFile'),
    source_file_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('audio', 'image', 'cueSheet', 'supplemental')),
    filename TEXT NOT NULL CHECK (length(trim(filename)) BETWEEN 1 AND 1024),
    blob_object_key TEXT,
    parent_source_file_id TEXT,
    cue_sheet_file_id TEXT,
    cue_file_index INTEGER CHECK (cue_file_index IS NULL OR cue_file_index BETWEEN 0 AND 999),
    cue_file_name TEXT CHECK (cue_file_name IS NULL OR length(cue_file_name) BETWEEN 1 AND 1024),
    created_at TEXT NOT NULL,
    FOREIGN KEY(source_file_entity_type, source_file_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
    FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key),
    FOREIGN KEY(parent_source_file_id) REFERENCES source_files(source_file_id),
    FOREIGN KEY(cue_sheet_file_id) REFERENCES source_files(source_file_id)
  );
  CREATE INDEX source_files_source ON source_files(source_id, source_file_id);
  CREATE INDEX source_files_blob ON source_files(blob_object_key);
  CREATE TABLE source_file_tags (
    source_file_id TEXT PRIMARY KEY NOT NULL,
    tags TEXT NOT NULL CHECK (json_valid(tags))
  );
  CREATE TABLE audio_variants (
    variant_entity_type TEXT NOT NULL DEFAULT 'audioVariant'
      CHECK (variant_entity_type = 'audioVariant'),
    variant_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    track_entity_type TEXT NOT NULL DEFAULT 'track' CHECK (track_entity_type = 'track'),
    track_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('stream', 'download')),
    format TEXT NOT NULL CHECK (length(trim(format)) BETWEEN 1 AND 64),
    blob_object_key TEXT NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY(variant_entity_type, variant_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
    FOREIGN KEY(track_entity_type, track_id) REFERENCES entities(entity_type, entity_id),
    FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key)
  );
  CREATE INDEX audio_variants_track ON audio_variants(track_id, purpose, variant_id);
  CREATE INDEX audio_variants_blob ON audio_variants(blob_object_key);

  CREATE TABLE images (
    image_entity_type TEXT NOT NULL DEFAULT 'image' CHECK (image_entity_type = 'image'),
    image_id TEXT PRIMARY KEY,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('album', 'artist', 'playlist')),
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 512),
    role TEXT CHECK (
      role IS NULL OR role = 'artwork' OR
      (role = 'heroBackground' AND owner_type = 'artist')
    ),
    source_file_entity_type TEXT NOT NULL DEFAULT 'sourceFile'
      CHECK (source_file_entity_type = 'sourceFile'),
    source_file_id TEXT NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    palette_algorithm TEXT NOT NULL CHECK (palette_algorithm = 'oklab-kmeans-v1'),
    dominant_color TEXT NOT NULL CHECK (
      length(dominant_color) = 7 AND substr(dominant_color, 1, 1) = '#'
    ),
    accent_color TEXT NOT NULL CHECK (
      length(accent_color) = 7 AND substr(accent_color, 1, 1) = '#'
    ),
    palette_swatches_json TEXT NOT NULL CHECK (
      json_valid(palette_swatches_json) AND json_type(palette_swatches_json) = 'array' AND
      json_array_length(palette_swatches_json) BETWEEN 1 AND 12
    ),
    created_at TEXT NOT NULL,
    FOREIGN KEY(image_entity_type, image_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
    FOREIGN KEY(owner_type, owner_id) REFERENCES entities(entity_type, entity_id),
    FOREIGN KEY(source_file_entity_type, source_file_id)
      REFERENCES entities(entity_type, entity_id)
  );
  CREATE UNIQUE INDEX images_owner_role_unique
    ON images(owner_type, owner_id, role) WHERE role IS NOT NULL;
  CREATE INDEX images_owner_created
    ON images(owner_type, owner_id, created_at DESC, image_id);
  CREATE TABLE image_variants (
    variant_entity_type TEXT NOT NULL DEFAULT 'imageVariant'
      CHECK (variant_entity_type = 'imageVariant'),
    variant_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    image_entity_type TEXT NOT NULL DEFAULT 'image' CHECK (image_entity_type = 'image'),
    image_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('thumbnail', 'artwork')),
    format TEXT NOT NULL CHECK (length(trim(format)) BETWEEN 1 AND 64),
    blob_object_key TEXT NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY(variant_entity_type, variant_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
    FOREIGN KEY(image_entity_type, image_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
    FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key)
  );
  CREATE INDEX image_variants_image ON image_variants(image_id, purpose, width, variant_id);
  CREATE INDEX image_variants_blob ON image_variants(blob_object_key);

  CREATE TABLE profiles (
    profile_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('owner', 'managed')),
    default_visibility TEXT NOT NULL CHECK (default_visibility IN ('visible', 'hidden')),
    policy_revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX profiles_single_owner ON profiles(kind) WHERE kind = 'owner';
  CREATE TABLE profile_visibility_rules (
    profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL CHECK (subject_type IN ('album', 'track', 'playlist', 'tag')),
    subject_id TEXT NOT NULL,
    effect TEXT NOT NULL CHECK (effect IN ('include', 'exclude')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(profile_id, subject_type, subject_id)
  );
  CREATE INDEX profile_visibility_subject
    ON profile_visibility_rules(subject_type, subject_id, profile_id);

  -- Audio analysis is measured, not edited, so it lives beside the track payload. Every
  -- track has one: ingest stores it before the track, which the deferred key allows within
  -- the transaction. Album values derive from their tracks; triggers mark an album whenever
  -- its membership or a member's analysis may have changed, and readers recompute the
  -- marked albums.
  CREATE TABLE track_analysis (
    track_entity_type TEXT NOT NULL DEFAULT 'track' CHECK (track_entity_type = 'track'),
    track_id TEXT PRIMARY KEY,
    algorithm TEXT NOT NULL CHECK (length(algorithm) BETWEEN 1 AND 128),
    integrated_lufs REAL,
    true_peak_dbtp REAL,
    loudness_range_lu REAL,
    audible_start_ms INTEGER CHECK (audible_start_ms IS NULL OR audible_start_ms >= 0),
    audible_end_ms INTEGER CHECK (audible_end_ms IS NULL OR audible_end_ms >= 0),
    mono INTEGER NOT NULL CHECK (mono IN (0, 1)),
    loudness_histogram TEXT NOT NULL,
    analysis TEXT NOT NULL,
    measured_at INTEGER NOT NULL,
    FOREIGN KEY(track_entity_type, track_id)
      REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE
      DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TABLE album_analysis (
    album_id TEXT PRIMARY KEY,
    integrated_lufs REAL,
    true_peak_dbtp REAL,
    track_count INTEGER NOT NULL CHECK (track_count >= 0),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE album_analysis_dirty (album_id TEXT PRIMARY KEY NOT NULL);
  CREATE TABLE analysis_changes (
    revision INTEGER NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('album', 'track')),
    entity_id TEXT NOT NULL,
    PRIMARY KEY(revision, entity_type, entity_id)
  );

  -- An entity upsert fires these triggers under its own conflict policy, which would override
  -- an OR IGNORE here, so they skip the albums that are already marked.
  CREATE TRIGGER album_analysis_track_inserted AFTER INSERT ON entities
  WHEN NEW.entity_type = 'track'
  BEGIN${markAlbum("json_extract(NEW.payload, '$.albumId')")}
  END;
  CREATE TRIGGER album_analysis_track_updated AFTER UPDATE ON entities
  WHEN NEW.entity_type = 'track'
  BEGIN${markAlbum("json_extract(OLD.payload, '$.albumId')")}${markAlbum("json_extract(NEW.payload, '$.albumId')")}
  END;
  CREATE TRIGGER album_analysis_measured AFTER INSERT ON track_analysis
  BEGIN${markAlbum(measuredAlbum)}
  END;
  CREATE TRIGGER album_analysis_remeasured AFTER UPDATE ON track_analysis
  BEGIN${markAlbum(measuredAlbum)}
  END;
`;
