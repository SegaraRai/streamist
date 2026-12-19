DELETE FROM account_invitations
WHERE owner = 0 AND id = :id
RETURNING id;
