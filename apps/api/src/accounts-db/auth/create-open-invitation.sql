INSERT INTO account_invitations
  (token_hash, username, owner, expires_at, id, created_at)
VALUES (:tokenHash, NULL, 0, :expiresAt, :id, :createdAt)
RETURNING id;
