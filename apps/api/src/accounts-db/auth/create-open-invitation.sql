INSERT INTO account_invitations
  (id, token_hash, username, owner, created_at, expires_at)
VALUES (:id, :tokenHash, NULL, 0, :createdAt, :expiresAt)
RETURNING id;
