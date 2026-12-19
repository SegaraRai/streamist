UPDATE sessions
SET last_seen_at = :now
WHERE token_hash = :tokenHash AND last_seen_at < :cutoff;
