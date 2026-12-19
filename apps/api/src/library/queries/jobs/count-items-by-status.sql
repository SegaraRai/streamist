SELECT status, COUNT(*) AS count
FROM job_items
WHERE job_id = :jobId
GROUP BY status;
