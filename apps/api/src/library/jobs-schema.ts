/** SQL expression converting an ISO-8601 timestamp string to epoch milliseconds. */
const millis = (value: string) => `CAST(ROUND(unixepoch(${value}, 'subsec') * 1000) AS INTEGER)`;

/** Tables rebuilt in child-before-parent order so foreign-key drops do not cascade unexpectedly. */
const REBUILT = [
  "cloud_dispatch",
  "ingest_expectations",
  "artifacts",
  "job_commands",
  "job_items",
  "jobs",
  "profile_visibility_rules",
  "profiles",
  "album_analysis",
  "deletion_outbox",
  "mutation_receipts",
  "trash",
];

/**
 * Normalizes job fields into typed columns (removing duplicate JSON payload fields and moving
 * `executor` to the parent `jobs` row), and rebuilds related tables to enforce `NOT NULL` primary
 * keys (SQLite otherwise allows NULL in non-INTEGER primary keys).
 */
export const JOBS_SCHEMA_MIGRATION = `
  ${REBUILT.map((table) => `ALTER TABLE ${table} RENAME TO old_${table};`).join("\n  ")}

  CREATE TABLE jobs (
    job_id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    -- Who transcodes its files: 'cloud', or 'local' for the computer that imported them.
    executor TEXT NOT NULL,
    status TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    updated_at INTEGER NOT NULL,
    hidden_at INTEGER
  );
  -- A job outlives the files it imported, so an item names its file without a key.
  CREATE TABLE job_items (
    item_id TEXT PRIMARY KEY NOT NULL,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    source_file_id TEXT NOT NULL,
    filename TEXT,
    status TEXT NOT NULL,
    error_json TEXT,
    -- Pictures the file embeds beyond those an import takes.
    skipped_pictures INTEGER,
    -- A CUE sheet the file embeds, until someone chooses its encoding.
    pending_cue_json TEXT,
    attempt INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    cloud_retries INTEGER NOT NULL DEFAULT 0,
    -- NULL for the items of a local job, which the server does not dispatch.
    cloud_priority INTEGER,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE job_commands (
    item_id TEXT PRIMARY KEY NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    command TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE
  );
  CREATE TABLE artifacts (
    artifact_id TEXT PRIMARY KEY NOT NULL,
    item_id TEXT NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    object_key TEXT
  );
  CREATE TABLE ingest_expectations (
    item_id TEXT PRIMARY KEY NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
    entities TEXT NOT NULL CHECK (json_valid(entities))
  );
  CREATE TABLE cloud_dispatch (
    item_id TEXT PRIMARY KEY NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    slot INTEGER UNIQUE,
    waiting_since INTEGER,
    checked_at INTEGER NOT NULL DEFAULT 0
  );

  INSERT INTO jobs
    SELECT job_id, payload ->> '$.kind',
      IIF(EXISTS (SELECT 1 FROM old_job_commands AS c
        WHERE c.job_id = j.job_id AND c.command ->> '$.executor' = 'local'), 'local', 'cloud'),
      status, idempotency_key, ${millis("payload ->> '$.requestedAt'")},
      ${millis("payload ->> '$.startedAt'")}, ${millis("payload ->> '$.finishedAt'")},
      ${millis("payload ->> '$.updatedAt'")}, hidden_at
    FROM old_jobs AS j;
  INSERT INTO job_items
    SELECT item_id, job_id, payload ->> '$.sourceFileId', payload ->> '$.filename', status,
      payload ->> '$.error', payload ->> '$.skippedPictures', payload ->> '$.pendingEmbeddedCue',
      attempt, lease_owner, lease_expires_at, cloud_retries, cloud_priority,
      ${millis("payload ->> '$.updatedAt'")}
    FROM old_job_items;
  INSERT INTO job_commands
    SELECT item_id, job_id, json_remove(command, '$.executor'), idempotency_key
    FROM old_job_commands;
  INSERT INTO artifacts SELECT artifact_id, item_id, status, object_key FROM old_artifacts;
  INSERT INTO ingest_expectations SELECT item_id, entities FROM old_ingest_expectations;
  INSERT INTO cloud_dispatch
    SELECT item_id, token, expires_at, slot, waiting_since, checked_at FROM old_cloud_dispatch;

  CREATE TABLE profiles (
    profile_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    default_visibility TEXT NOT NULL,
    policy_revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE profile_visibility_rules (
    profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    effect TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(profile_id, subject_type, subject_id)
  );
  CREATE TABLE album_analysis (
    album_id TEXT PRIMARY KEY NOT NULL,
    integrated_lufs REAL,
    true_peak_dbtp REAL,
    track_count INTEGER NOT NULL CHECK (track_count >= 0),
    updated_at INTEGER NOT NULL
  );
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
  CREATE TABLE mutation_receipts (
    mutation_id TEXT PRIMARY KEY NOT NULL,
    receipt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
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
  INSERT INTO profiles
    SELECT profile_id, name, kind, default_visibility, policy_revision, created_at, updated_at
    FROM old_profiles;
  INSERT INTO profile_visibility_rules
    SELECT profile_id, subject_type, subject_id, effect, updated_at FROM old_profile_visibility_rules;
  INSERT INTO album_analysis
    SELECT album_id, integrated_lufs, true_peak_dbtp, track_count, updated_at FROM old_album_analysis;
  INSERT INTO deletion_outbox
    SELECT object_key, reason, attempt, next_attempt_at, completed_at, lease_owner,
      lease_expires_at, last_error
    FROM old_deletion_outbox;
  INSERT INTO mutation_receipts SELECT mutation_id, receipt, created_at FROM old_mutation_receipts;
  INSERT INTO trash
    SELECT trash_id, kind, subject_id, name, track_count, image_count, byte_size, deleted_at,
      purge_at, snapshot
    FROM old_trash;

  -- The batches of a bulk import that were applied, so that one sent again is not applied twice.
  CREATE TABLE import_batches (
    batch_id TEXT PRIMARY KEY NOT NULL,
    end_revision INTEGER NOT NULL,
    entity_count INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  );
  INSERT INTO import_batches
    SELECT batch_id, end_revision, entity_count, applied_at FROM migration_batches;
  DROP TABLE migration_batches;

  ${REBUILT.map((table) => `DROP TABLE old_${table};`).join("\n  ")}

  CREATE INDEX jobs_status ON jobs(status);
  CREATE INDEX job_items_lease ON job_items(status, lease_expires_at);
  CREATE INDEX job_items_progress ON job_items(job_id, status);
  CREATE INDEX cloud_ready ON job_items(cloud_priority, item_id)
    WHERE status = 'pending' AND cloud_priority IS NOT NULL;
  CREATE INDEX job_commands_job ON job_commands(job_id);
  CREATE INDEX artifacts_item ON artifacts(item_id);
  CREATE UNIQUE INDEX profiles_single_owner ON profiles(kind) WHERE kind = 'owner';
  CREATE INDEX profile_visibility_subject
    ON profile_visibility_rules(subject_type, subject_id, profile_id);
  CREATE INDEX mutation_receipts_created ON mutation_receipts(created_at);
  CREATE INDEX trash_purge ON trash(purge_at)
`;
