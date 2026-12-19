INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
VALUES (:objectKey, 'discarded_job', 0, :nextAttemptAt)
ON CONFLICT(object_key) DO NOTHING;
