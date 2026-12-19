SELECT object_key, attempt
FROM deletion_outbox
WHERE completed_at IS NULL AND lease_owner = :leaseOwner
ORDER BY next_attempt_at, object_key
LIMIT :limit;
