-- Inserts nothing unless the token before it was just rotated to this one: a token that was signed
-- out or used since it was read must not bring its grant back.
INSERT INTO oauth_refresh_tokens (token_hash, grant_id, created_at, expires_at)
SELECT :tokenHash, grant_id, :createdAt, :expiresAt
FROM oauth_refresh_tokens
WHERE token_hash = :previousTokenHash AND replaced_by_hash = :tokenHash
RETURNING token_hash;
