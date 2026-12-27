INSERT INTO oauth_refresh_tokens (token_hash, grant_id, created_at, expires_at)
VALUES (:tokenHash, :grantId, :createdAt, :expiresAt);
