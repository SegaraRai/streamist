INSERT INTO deletion_outbox (object_key, reason, attempt, next_attempt_at)
VALUES (:objectKey, 'unreferenced_failed_artifact', 0, :nextAttemptAt)
ON CONFLICT (object_key) DO UPDATE SET
  reason = excluded.reason,
  attempt = 0,
  next_attempt_at = excluded.next_attempt_at,
  lease_owner = NULL,
  lease_expires_at = NULL,
  last_error = NULL,
  completed_at = NULL;
