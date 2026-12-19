SELECT object_key
FROM deletion_outbox
WHERE completed_at IS NULL
  AND next_attempt_at <= :now
  AND (lease_expires_at IS NULL OR lease_expires_at <= :now)
ORDER BY next_attempt_at, object_key
LIMIT :limit;
