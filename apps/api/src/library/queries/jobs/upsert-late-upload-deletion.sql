INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
VALUES (:objectKey, 'discarded_job', 0, :nextAttemptAt)
ON CONFLICT(object_key) DO UPDATE SET
  next_attempt_at = MAX(next_attempt_at, excluded.next_attempt_at),
  completed_at = NULL,
  attempt = 0;
