SELECT status, lease_owner, attempt, payload
FROM job_items
WHERE job_id = :jobId AND item_id = :itemId;
