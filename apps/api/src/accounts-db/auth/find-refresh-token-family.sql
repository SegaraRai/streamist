SELECT family_id, client_id
FROM oauth_refresh_tokens
WHERE token_hash = :tokenHash;
