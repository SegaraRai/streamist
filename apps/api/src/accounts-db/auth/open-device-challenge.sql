UPDATE sessions
SET device_challenge = :challenge, device_challenge_expires_at = :challengeExpiresAt
WHERE id = :id AND device_key IS NOT NULL;
