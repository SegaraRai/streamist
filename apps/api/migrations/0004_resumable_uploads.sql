ALTER TABLE uploads ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN aborted_at INTEGER;
UPDATE uploads SET last_activity_at = created_at WHERE last_activity_at = 0;

CREATE TABLE upload_parts (
  source_file_id TEXT NOT NULL REFERENCES uploads(source_file_id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source_file_id, part_number)
);
