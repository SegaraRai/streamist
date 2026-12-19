SELECT token_hash, family_id, generation, user_id, client_id, scope, expires_at,
       revoked_at, replaced_by_hash
FROM oauth_refresh_tokens
WHERE token_hash = :tokenHash;
