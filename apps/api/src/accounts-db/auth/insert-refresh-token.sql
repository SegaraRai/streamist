INSERT INTO oauth_refresh_tokens
  (token_hash, family_id, generation, user_id, client_id, scope, expires_at, created_at)
VALUES (:tokenHash, :familyId, :generation, :userId, :clientId, :scope, :expiresAt, :createdAt);
