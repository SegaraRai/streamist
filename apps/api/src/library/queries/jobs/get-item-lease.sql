SELECT status, lease_owner, attempt
FROM job_items
WHERE job_id = :jobId AND item_id = :itemId;
