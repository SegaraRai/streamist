SELECT job_id, kind, executor, status, created_at, started_at, finished_at, updated_at
FROM jobs
WHERE idempotency_key = :idempotencyKey;
