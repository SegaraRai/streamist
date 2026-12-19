SELECT id, username, created_at, expires_at
FROM account_invitations
WHERE owner = 0 AND expires_at > :now
ORDER BY created_at DESC;
