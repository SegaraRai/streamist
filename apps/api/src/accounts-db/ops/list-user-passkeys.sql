SELECT id, name, created_at, device_type, backed_up, transports
FROM passkeys
WHERE user_id = :userId
ORDER BY created_at;
