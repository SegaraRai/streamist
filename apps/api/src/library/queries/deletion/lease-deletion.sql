UPDATE deletion_outbox
SET lease_owner = :leaseOwner, lease_expires_at = :leaseExpiresAt
WHERE object_key = :objectKey
  AND completed_at IS NULL
  AND next_attempt_at <= :now
  AND (lease_expires_at IS NULL OR lease_expires_at <= :now);
