SELECT i.item_id, i.payload, c.command
FROM job_items i
JOIN job_commands c ON c.item_id = i.item_id
WHERE i.job_id = :jobId AND i.status = 'failed' AND i.item_id = :itemId;
