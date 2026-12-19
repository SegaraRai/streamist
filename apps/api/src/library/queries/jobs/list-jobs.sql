SELECT payload, status, created_at, job_id
FROM jobs
WHERE hidden_at IS NULL
ORDER BY created_at DESC, job_id DESC
LIMIT :limit;
