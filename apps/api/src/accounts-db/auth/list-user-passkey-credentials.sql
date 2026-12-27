SELECT id, transports
FROM passkeys
WHERE user_id = :userId;
