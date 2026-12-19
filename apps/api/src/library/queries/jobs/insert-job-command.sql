INSERT INTO job_commands(item_id, job_id, command, idempotency_key)
VALUES (:itemId, :jobId, :command, :idempotencyKey);
