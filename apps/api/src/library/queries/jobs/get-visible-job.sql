SELECT payload, status
FROM jobs
WHERE job_id = :jobId AND hidden_at IS NULL;
