DELETE FROM passkeys
WHERE id = :passkeyId AND user_id = :userId
  AND (SELECT COUNT(*) FROM passkeys WHERE user_id = :userId) > 1
RETURNING id;
