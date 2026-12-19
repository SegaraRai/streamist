UPDATE job_items
SET status = 'pending',
    payload = :payload,
    lease_owner = NULL,
    lease_expires_at = NULL,
    updated_at = :updatedAt
WHERE job_id = :jobId AND item_id = :itemId;
