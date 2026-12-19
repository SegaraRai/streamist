SELECT next_attempt_at, lease_expires_at
FROM deletion_outbox
WHERE completed_at IS NULL;
