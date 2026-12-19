SELECT items.item_id, commands.command
FROM job_items items
JOIN job_commands commands ON commands.item_id = items.item_id
WHERE items.job_id = :jobId AND items.status NOT IN ('succeeded', 'skipped');
