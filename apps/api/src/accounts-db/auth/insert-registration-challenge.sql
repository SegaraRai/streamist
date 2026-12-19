INSERT INTO auth_challenges
  (id, challenge, kind, username, display_name, expires_at, created_at, invitation_hash)
VALUES (:id, :challenge, 'registration', :username, :displayName, :expiresAt, :createdAt, :invitationHash);
