SELECT 1 AS present
FROM job_commands
WHERE job_id = :jobId AND json_extract(command, '$.executor') = 'local'
LIMIT 1;
