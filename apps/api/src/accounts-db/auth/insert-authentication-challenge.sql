INSERT INTO auth_challenges
  (id, challenge, kind, expires_at, created_at)
VALUES (:id, :challenge, 'authentication', :expiresAt, :createdAt);
