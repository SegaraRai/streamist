INSERT INTO jobs (job_id, kind, executor, status, idempotency_key, created_at, updated_at)
VALUES (:jobId, :kind, :executor, 'queued', :idempotencyKey, :now, :now);
