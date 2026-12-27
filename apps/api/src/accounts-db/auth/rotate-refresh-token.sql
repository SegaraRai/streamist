UPDATE oauth_refresh_tokens
SET replaced_by_hash = :replacedByHash
WHERE token_hash = :tokenHash AND replaced_by_hash IS NULL;
