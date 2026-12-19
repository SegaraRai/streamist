DELETE FROM sessions
WHERE user_id = :userId AND id NOT IN (
  SELECT id FROM sessions WHERE user_id = :userId ORDER BY created_at DESC LIMIT :limit
);
