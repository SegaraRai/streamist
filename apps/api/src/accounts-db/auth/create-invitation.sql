-- Takes the place of an earlier link for the username, whose open registrations end with it.
INSERT OR REPLACE INTO account_invitations
  (id, token_hash, username, owner, created_at, expires_at)
SELECT :id, :tokenHash, :username, 0, :createdAt, :expiresAt
WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = :username COLLATE NOCASE)
RETURNING id;
