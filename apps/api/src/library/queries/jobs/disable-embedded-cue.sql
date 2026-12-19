UPDATE job_commands
SET command = json_set(command, '$.allowEmbeddedCue', json('false'))
WHERE job_id = :jobId AND item_id = :itemId;
