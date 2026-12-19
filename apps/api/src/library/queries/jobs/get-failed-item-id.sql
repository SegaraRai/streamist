SELECT item_id
FROM job_items
WHERE job_id = :jobId AND status = 'failed' AND item_id = :itemId;
