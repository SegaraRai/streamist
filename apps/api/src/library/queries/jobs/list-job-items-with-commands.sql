SELECT items.status, commands.command
FROM job_commands commands
JOIN job_items items ON items.item_id = commands.item_id
WHERE commands.job_id = :jobId
ORDER BY commands.item_id;
