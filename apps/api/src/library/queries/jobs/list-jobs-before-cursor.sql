SELECT payload, status, created_at, job_id
FROM jobs
WHERE hidden_at IS NULL
  AND (created_at < :createdAt OR (created_at = :createdAt AND job_id < :jobId))
ORDER BY created_at DESC, job_id DESC
LIMIT :limit;
