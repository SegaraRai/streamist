INSERT INTO auth_challenges
  (id, challenge, kind, username, display_name, user_id, expires_at, created_at)
VALUES (:id, :challenge, 'registration', :username, :displayName, :userId, :expiresAt, :createdAt);
