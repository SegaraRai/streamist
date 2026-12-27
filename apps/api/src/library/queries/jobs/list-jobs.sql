SELECT job_id, kind, executor, status, created_at, started_at, finished_at, updated_at
FROM jobs
WHERE hidden_at IS NULL
ORDER BY created_at DESC, job_id DESC
LIMIT :limit;
