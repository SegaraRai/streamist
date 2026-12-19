SELECT id, token_hash, created_at, last_seen_at, expires_at, user_agent
FROM sessions
WHERE user_id = :userId AND expires_at > :now
ORDER BY created_at DESC;
