INSERT INTO account_invitations (id, token_hash, username, owner, created_at, expires_at)
SELECT :id, :tokenHash, NULL, 1, :createdAt, :expiresAt
WHERE NOT EXISTS (SELECT 1 FROM users)
RETURNING id;
