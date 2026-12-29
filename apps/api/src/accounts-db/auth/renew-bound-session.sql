-- Do not extend the replaced cookie past its original expiration.
UPDATE sessions
SET previous_token_hash = token_hash,
    previous_token_expires_at = MIN(token_expires_at, :previousTokenExpiresAt),
    token_hash = :newTokenHash, token_expires_at = :tokenExpiresAt,
    device_challenge = :challenge, device_challenge_expires_at = :challengeExpiresAt,
    last_seen_at = :now
WHERE id = :id AND device_key IS NOT NULL AND device_challenge = :usedChallenge
RETURNING id;
