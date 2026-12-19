INSERT INTO account_invitations (token_hash, username, owner, expires_at, id, created_at)
SELECT :tokenHash, NULL, 1, :expiresAt, lower(hex(randomblob(16))), CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM users)
RETURNING id;
