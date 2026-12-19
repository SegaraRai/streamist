UPDATE passkeys
SET name = :name
WHERE id = :passkeyId AND user_id = :userId
RETURNING id;
