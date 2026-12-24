-- Every upload counts the files of its source, which without this reads all uploads of the account.
CREATE INDEX IF NOT EXISTS uploads_source ON uploads(user_id, source_id, status);
-- The unique index on (family_id, generation) serves the same lookups.
DROP INDEX IF EXISTS oauth_refresh_tokens_family;
