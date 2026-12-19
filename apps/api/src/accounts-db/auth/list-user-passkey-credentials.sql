SELECT id, transports
FROM passkeys
WHERE user_id = :userId AND id IS NOT NULL;
