SELECT payload, command
FROM jobs
WHERE idempotency_key = :idempotencyKey;
