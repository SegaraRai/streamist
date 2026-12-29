/** The tables of jobs, the files they process, and their dispatch to the cloud. */
export const JOBS_SCHEMA = `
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
    -- A hidden job stays, so that a later commit of the same source finds it instead of importing
    -- the files again or discarding them.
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
  -- The \`[entityType, entityId]\` pairs that each completed item made, so that integrity checks need
  -- not parse the command of every item.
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

  CREATE INDEX jobs_status ON jobs(status);
  CREATE INDEX job_items_lease ON job_items(status, lease_expires_at);
  CREATE INDEX job_items_progress ON job_items(job_id, status);
  CREATE INDEX cloud_ready ON job_items(cloud_priority, item_id)
    WHERE status = 'pending' AND cloud_priority IS NOT NULL;
  CREATE INDEX job_commands_job ON job_commands(job_id);
  CREATE INDEX artifacts_item ON artifacts(item_id);
  -- The integrity check compares artifacts with the bucket's listing, a range of keys at a time.
  CREATE INDEX artifacts_object ON artifacts(object_key);
`;
