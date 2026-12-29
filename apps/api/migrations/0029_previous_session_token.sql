-- Previous session token replaced by the current one. Accepted briefly for in-flight requests sent
-- before the rotated cookie arrived. NULL until the first rotation.
ALTER TABLE sessions ADD COLUMN previous_token_hash TEXT;
ALTER TABLE sessions ADD COLUMN previous_token_expires_at INTEGER;
CREATE INDEX sessions_previous_token_hash ON sessions(previous_token_hash);
