SELECT job_id
FROM jobs
WHERE idempotency_key = :idempotencyKey;
