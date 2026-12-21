UPDATE sessions
SET token_hash = :newTokenHash, token_expires_at = :tokenExpiresAt, device_key = :deviceKey,
    device_challenge = :challenge, device_challenge_expires_at = :challengeExpiresAt,
    last_seen_at = :now
WHERE token_hash = :tokenHash AND device_key IS NULL AND device_challenge = :usedChallenge
RETURNING id;
