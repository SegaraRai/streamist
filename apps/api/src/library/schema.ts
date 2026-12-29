import { ENTITY_CHANGES_SCHEMA } from "./changes-schema.ts";
import { JOBS_SCHEMA } from "./jobs-schema.ts";
import { RELATIONAL_SCHEMA } from "./relational-schema.ts";
import { SEEN_VIEWS_SCHEMA } from "./seen-schema.ts";

/** The state of the library itself, and what it keeps beside its entities and jobs. */
const LIBRARY_TABLES = `
  CREATE TABLE library_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_repair_json TEXT CHECK (last_repair_json IS NULL OR json_valid(last_repair_json)),
    -- The account that the library belongs to.
    owner_id TEXT
  );
  INSERT INTO library_state(singleton, revision, created_at, updated_at)
  VALUES (1, 0, unixepoch('subsec') * 1000, unixepoch('subsec') * 1000);

  -- How the owner wants the library organized, in one row; none until they first save it.
  CREATE TABLE library_policy (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    text TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE profiles (
    profile_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    default_visibility TEXT NOT NULL,
    policy_revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX profiles_single_owner ON profiles(kind) WHERE kind = 'owner';
  CREATE TABLE profile_visibility_rules (
    profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    effect TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(profile_id, subject_type, subject_id)
  );
  CREATE INDEX profile_visibility_subject
    ON profile_visibility_rules(subject_type, subject_id, profile_id);

  CREATE TABLE mutation_receipts (
    mutation_id TEXT PRIMARY KEY NOT NULL,
    receipt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX mutation_receipts_created ON mutation_receipts(created_at);
  -- The batches of a bulk import that were applied, so that one sent again is not applied twice.
  CREATE TABLE import_batches (
    batch_id TEXT PRIMARY KEY NOT NULL,
    end_revision INTEGER NOT NULL,
    entity_count INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  );

  -- Soft-deleted entities remain restorable until \`purge_at\`, retaining their R2 objects until purged.
  CREATE TABLE trash (
    trash_id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    name TEXT NOT NULL,
    track_count INTEGER NOT NULL,
    image_count INTEGER NOT NULL,
    byte_size INTEGER NOT NULL,
    deleted_at INTEGER NOT NULL,
    purge_at INTEGER NOT NULL,
    snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
  );
  CREATE INDEX trash_purge ON trash(purge_at);
  CREATE TABLE trash_objects (
    trash_id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    PRIMARY KEY(trash_id, object_key)
  );
  CREATE INDEX trash_objects_key ON trash_objects(object_key);
  CREATE TABLE deletion_outbox (
    object_key TEXT PRIMARY KEY NOT NULL,
    reason TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    completed_at INTEGER,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    last_error TEXT
  );

  -- Merged albums and artists keep a pointer to their target so old links redirect.
  CREATE TABLE entity_redirects (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('album', 'artist')),
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(entity_type, source_id)
  );
  CREATE INDEX entity_redirects_target ON entity_redirects(entity_type, target_id);
  CREATE INDEX entity_redirects_created ON entity_redirects(created_at);

  -- Per-profile play history. Records outlive deleted tracks (no foreign key; stores title/artist
  -- snapshots). \`seq\` orders arrival for incremental sandbox sync (offline plays arrive late with
  -- older timestamps). \`play_purges\` records erased windows so delayed device uploads do not
  -- resurrect purged history.
  CREATE TABLE plays (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    play_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    album_id TEXT,
    track_title TEXT NOT NULL,
    artist_name TEXT NOT NULL,
    album_title TEXT,
    started_at INTEGER NOT NULL,
    utc_offset_minutes INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    listened_ms INTEGER NOT NULL CHECK (listened_ms >= 0),
    end_position_ms INTEGER NOT NULL CHECK (end_position_ms >= 0),
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    start_reason TEXT NOT NULL,
    end_reason TEXT NOT NULL,
    user_queued INTEGER NOT NULL CHECK (user_queued IN (0, 1)),
    shuffled INTEGER NOT NULL CHECK (shuffled IN (0, 1)),
    context_kind TEXT,
    context_id TEXT,
    device_id TEXT NOT NULL,
    device_kind TEXT NOT NULL
  );
  CREATE INDEX plays_by_time ON plays(profile_id, started_at);
  CREATE INDEX plays_by_play ON plays(profile_id, play_id);
  CREATE TABLE play_purges (
    purge_id INTEGER PRIMARY KEY,
    profile_id TEXT NOT NULL,
    started_from INTEGER NOT NULL,
    started_until INTEGER NOT NULL,
    purged_at INTEGER NOT NULL
  );
  CREATE INDEX play_purges_by_profile ON play_purges(profile_id);

  -- Derived from other tables by \`texts.ts\`, populated lazily on first read.
  CREATE TABLE library_texts (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL,
    sort_key TEXT,
    folded TEXT NOT NULL,
    letters TEXT NOT NULL,
    readable INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX library_texts_sorted ON library_texts(type, sort_key, id)
    WHERE sort_key IS NOT NULL;
  CREATE TABLE library_texts_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    version INTEGER NOT NULL,
    cursor INTEGER NOT NULL
  );
`;

/** The library database of v0.11.0; later changes to it are migrations in `migrate.ts`. */
export const LIBRARY_SCHEMA = `${LIBRARY_TABLES}${RELATIONAL_SCHEMA}${JOBS_SCHEMA}${ENTITY_CHANGES_SCHEMA}${SEEN_VIEWS_SCHEMA}`;
