SELECT job_id, kind, executor, status, created_at, started_at, finished_at, updated_at, hidden_at
FROM jobs
WHERE job_id = :jobId;
