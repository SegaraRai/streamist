INSERT INTO sessions
  (id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent,
   device_challenge, device_challenge_expires_at)
VALUES (:id, :tokenHash, :userId, :expiresAt, :createdAt, :lastSeenAt, :userAgent,
        :deviceChallenge, :deviceChallengeExpiresAt);
