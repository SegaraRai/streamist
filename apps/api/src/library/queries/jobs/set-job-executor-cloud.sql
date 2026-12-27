UPDATE jobs
SET executor = 'cloud'
WHERE job_id = :jobId;
