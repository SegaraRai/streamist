-- When an upload's source was committed. A completed upload whose source never is gets
-- discarded after a while, together with its stored object.
ALTER TABLE uploads ADD COLUMN committed_at INTEGER;
CREATE INDEX uploads_uncommitted ON uploads(status, completed_at) WHERE committed_at IS NULL;
