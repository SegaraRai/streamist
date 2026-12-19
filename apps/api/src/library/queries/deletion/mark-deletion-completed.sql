UPDATE deletion_outbox
SET completed_at = :completedAt,
    lease_owner = NULL,
    lease_expires_at = NULL,
    last_error = NULL
WHERE object_key = :objectKey AND lease_owner = :leaseOwner;
