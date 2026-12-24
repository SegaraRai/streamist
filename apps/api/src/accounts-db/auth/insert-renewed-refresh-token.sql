-- Inserts nothing unless the token before it was just rotated to this one: a token that was signed
-- out or used since it was read must not bring its grant back.
INSERT INTO oauth_refresh_tokens
  (token_hash, family_id, generation, user_id, client_id, scope, expires_at, created_at)
SELECT :tokenHash, family_id, generation + 1, user_id, client_id, scope, :expiresAt, :createdAt
FROM oauth_refresh_tokens
WHERE token_hash = :previousTokenHash AND replaced_by_hash = :tokenHash
RETURNING token_hash;
