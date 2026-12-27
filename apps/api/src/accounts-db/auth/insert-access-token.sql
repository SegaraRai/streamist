-- Belongs to the grant of the refresh token issued with it, and is not issued without that one.
INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at)
SELECT :tokenHash, grant_id, :expiresAt
FROM oauth_refresh_tokens
WHERE token_hash = :refreshTokenHash;
