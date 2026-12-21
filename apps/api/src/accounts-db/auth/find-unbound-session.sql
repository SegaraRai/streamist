SELECT id, device_challenge, device_challenge_expires_at
FROM sessions
WHERE token_hash = :tokenHash AND expires_at > :now AND device_key IS NULL AND id IS NOT NULL;
