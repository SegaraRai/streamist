DELETE FROM account_invitations
WHERE token_hash = (SELECT invitation_hash FROM auth_challenges WHERE id = :challengeId);
