SELECT id, username, owner
FROM account_invitations
WHERE token_hash = :tokenHash AND expires_at > :now
  AND (owner = 0 OR NOT EXISTS (SELECT 1 FROM users));
