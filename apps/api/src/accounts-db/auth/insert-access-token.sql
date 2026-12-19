INSERT INTO oauth_access_tokens
  (token_hash, family_id, user_id, client_id, scope, expires_at, created_at)
VALUES (:tokenHash, :familyId, :userId, :clientId, :scope, :expiresAt, :createdAt);
