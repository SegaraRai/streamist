UPDATE oauth_refresh_tokens
SET revoked_at = :now, replaced_by_hash = :replacedByHash, used_at = :now
WHERE token_hash = :tokenHash AND revoked_at IS NULL AND replaced_by_hash IS NULL;
