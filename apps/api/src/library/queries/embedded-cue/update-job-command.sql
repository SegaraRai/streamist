UPDATE job_commands
SET command = :command
WHERE job_id = :jobId AND item_id = :itemId;
