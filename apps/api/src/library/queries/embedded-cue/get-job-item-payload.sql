SELECT payload
FROM job_items
WHERE job_id = :jobId AND item_id = :itemId;
