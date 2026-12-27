SELECT i.item_id, i.filename, i.pending_cue_json, c.command, j.executor
FROM job_items AS i
JOIN job_commands AS c ON c.item_id = i.item_id
JOIN jobs AS j ON j.job_id = i.job_id
WHERE i.job_id = :jobId AND i.status = 'failed' AND i.item_id = :itemId;
