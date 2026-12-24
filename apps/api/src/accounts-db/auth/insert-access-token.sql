-- Belongs to the grant of the refresh token issued with it, and is not issued without that one.
INSERT INTO oauth_access_tokens
  (token_hash, family_id, user_id, client_id, scope, expires_at, created_at)
SELECT :tokenHash, family_id, user_id, client_id, scope, :expiresAt, :createdAt
FROM oauth_refresh_tokens
WHERE token_hash = :refreshTokenHash;
