SELECT command
FROM job_commands
WHERE job_id = :jobId
ORDER BY item_id;
