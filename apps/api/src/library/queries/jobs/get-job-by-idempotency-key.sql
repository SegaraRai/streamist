SELECT job_id, payload, command, status
FROM jobs
WHERE idempotency_key = :idempotencyKey AND job_id IS NOT NULL;
