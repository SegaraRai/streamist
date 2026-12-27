SELECT items.item_id, commands.command, jobs.executor
FROM job_items items
JOIN job_commands commands ON commands.item_id = items.item_id
JOIN jobs ON jobs.job_id = items.job_id
WHERE items.job_id = :jobId AND items.status NOT IN ('succeeded', 'skipped');
