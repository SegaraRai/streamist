UPDATE jobs
SET status = :status, updated_at = :now, finished_at = :finishedAt,
    started_at = CASE WHEN :status = 'running' THEN COALESCE(started_at, :now) ELSE started_at END
WHERE job_id = :jobId;
