SELECT id, device_key, device_challenge, device_challenge_expires_at
FROM sessions
WHERE id = :id AND expires_at > :now AND device_key IS NOT NULL;
