-- The cookie that the current one replaced. A request that left the browser before the new cookie
-- arrived still carries it, so it works for a moment longer. NULL until the cookie first changes.
ALTER TABLE sessions ADD COLUMN previous_token_hash TEXT;
ALTER TABLE sessions ADD COLUMN previous_token_expires_at INTEGER;
CREATE INDEX sessions_previous_token_hash ON sessions(previous_token_hash);
