-- An upload need not declare its SHA-256: the server measures every file itself.
CREATE TABLE uploads_next (
  source_file_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  upload_id TEXT,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('audio', 'image', 'cueSheet', 'supplemental')),
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  expected_sha256 TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'aborted')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  image_owner TEXT,
  last_activity_at INTEGER NOT NULL DEFAULT 0,
  aborted_at INTEGER,
  cue_binding TEXT,
  committed_at INTEGER,
  text_encoding TEXT
);

INSERT INTO uploads_next (
  source_file_id, user_id, source_id, object_key, upload_id, filename, kind, media_type,
  byte_size, expected_sha256, status, created_at, completed_at, image_owner, last_activity_at,
  aborted_at, cue_binding, committed_at, text_encoding
)
SELECT
  source_file_id, user_id, source_id, object_key, upload_id, filename, kind, media_type,
  byte_size, expected_sha256, status, created_at, completed_at, image_owner, last_activity_at,
  aborted_at, cue_binding, committed_at, text_encoding
FROM uploads;

CREATE TABLE upload_parts_backup AS SELECT * FROM upload_parts;
DROP TABLE upload_parts;
DROP TABLE uploads;
ALTER TABLE uploads_next RENAME TO uploads;
CREATE INDEX uploads_user_status ON uploads(user_id, status);
CREATE INDEX uploads_uncommitted ON uploads(status, completed_at) WHERE committed_at IS NULL;

CREATE TABLE upload_parts (
  source_file_id TEXT NOT NULL REFERENCES uploads(source_file_id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source_file_id, part_number)
);

INSERT INTO upload_parts(source_file_id, part_number, etag, byte_size, updated_at)
SELECT source_file_id, part_number, etag, byte_size, updated_at FROM upload_parts_backup;
DROP TABLE upload_parts_backup;
