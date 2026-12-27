DELETE FROM account_invitations
WHERE expires_at <= :now;
