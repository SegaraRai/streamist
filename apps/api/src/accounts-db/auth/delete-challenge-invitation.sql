-- Its challenges go with it.
DELETE FROM account_invitations
WHERE id = (SELECT invitation_id FROM auth_challenges WHERE id = :challengeId);
