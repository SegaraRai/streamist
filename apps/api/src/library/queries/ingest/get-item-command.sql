SELECT command.command, job.executor
FROM job_commands AS command
JOIN jobs AS job ON job.job_id = command.job_id
WHERE command.item_id = :itemId;
