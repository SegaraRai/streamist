SELECT COUNT(*) AS count
FROM account_invitations
WHERE owner = 0 AND expires_at > :now;
