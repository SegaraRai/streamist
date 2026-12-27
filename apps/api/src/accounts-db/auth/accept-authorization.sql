UPDATE oauth_authorizations
SET code_hash = :codeHash, scope = :scope, name = :name, expires_at = :expiresAt
WHERE request_hash = :requestHash AND user_id = :userId AND code_hash IS NULL
RETURNING request_hash;
