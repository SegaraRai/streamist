UPDATE job_commands
SET command = json_set(command, '$.executor', 'cloud')
WHERE job_id = :jobId;
