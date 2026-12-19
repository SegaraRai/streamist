SELECT 1 AS found
FROM account_invitations
WHERE owner = 0 AND expires_at > :now AND username = :username COLLATE NOCASE;
