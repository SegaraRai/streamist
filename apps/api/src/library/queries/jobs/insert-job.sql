INSERT INTO jobs(job_id, payload, command, status, idempotency_key, created_at, updated_at)
VALUES (:jobId, :payload, :command, 'queued', :idempotencyKey, :createdAt, :updatedAt);
