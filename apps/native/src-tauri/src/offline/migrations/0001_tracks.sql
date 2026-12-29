-- Initial schema: a `track` row with `queued IS NULL` is saved locally; `file` tracks stored
-- media files shared across all profiles of an account.
CREATE TABLE library (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  revision INTEGER NOT NULL,
  session TEXT NOT NULL,
  profile_id TEXT,
  PRIMARY KEY (account, profile)
) WITHOUT ROWID;
CREATE TABLE entity (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (account, profile, key)
) WITHOUT ROWID;
CREATE TABLE track (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  id TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  queued INTEGER,
  PRIMARY KEY (account, profile, id)
) WITHOUT ROWID;
CREATE INDEX track_queue ON track (queued) WHERE queued IS NOT NULL;
CREATE TABLE track_image (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  track TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (account, profile, track, path),
  FOREIGN KEY (account, profile, track)
    REFERENCES track (account, profile, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE file (
  account TEXT NOT NULL,
  path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (account, path)
) WITHOUT ROWID;
