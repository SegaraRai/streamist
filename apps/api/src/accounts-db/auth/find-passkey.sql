SELECT user_id, public_key, counter, transports
FROM passkeys
WHERE id = :id;
