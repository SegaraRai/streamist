INSERT INTO users
  (id, username, display_name, locale, durable_object_name, created_at, updated_at, is_owner)
SELECT :id, c.username, c.display_name, 'auto', :durableObjectName, :createdAt, :updatedAt, i.owner
FROM auth_challenges c
JOIN account_invitations i ON i.token_hash = c.invitation_hash
WHERE c.id = :challengeId AND c.kind = 'registration' AND c.expires_at > :now AND i.expires_at > :now
  AND (i.username IS NULL OR i.username = c.username COLLATE NOCASE)
  AND (i.owner = 0 OR NOT EXISTS (SELECT 1 FROM users))
RETURNING id;
