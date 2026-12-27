INSERT INTO users
  (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
SELECT :id, c.username, c.display_name, :durableObjectName, :createdAt, :updatedAt, i.owner
FROM auth_challenges c
JOIN account_invitations i ON i.id = c.invitation_id
WHERE c.id = :challengeId AND c.expires_at > :now AND i.expires_at > :now
  AND (i.username IS NULL OR i.username = c.username COLLATE NOCASE)
  AND (i.owner = 0 OR NOT EXISTS (SELECT 1 FROM users))
RETURNING id;
