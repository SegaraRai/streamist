UPDATE deletion_outbox
SET attempt = :attempt,
    next_attempt_at = :nextAttemptAt,
    lease_owner = NULL,
    lease_expires_at = NULL,
    last_error = :lastError
WHERE object_key = :objectKey AND lease_owner = :leaseOwner;
