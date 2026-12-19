INSERT INTO account_invitations
  (token_hash, username, owner, expires_at, id, created_at)
SELECT :tokenHash, :username, 0, :expiresAt, :id, :createdAt
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = :username COLLATE NOCASE)
ON CONFLICT(username) DO UPDATE SET
  token_hash = excluded.token_hash,
  username = excluded.username,
  expires_at = excluded.expires_at,
  id = excluded.id,
  created_at = excluded.created_at
RETURNING id;
