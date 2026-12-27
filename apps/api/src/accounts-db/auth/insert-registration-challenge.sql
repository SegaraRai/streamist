-- Inserts nothing if the link was used or revoked meanwhile, so that the challenge is not found.
INSERT INTO auth_challenges (id, challenge, invitation_id, username, display_name, expires_at)
SELECT :id, :challenge, id, :username, :displayName, :expiresAt
FROM account_invitations
WHERE id = :invitationId;
