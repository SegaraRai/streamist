UPDATE job_items
SET payload = :payload, updated_at = :updatedAt
WHERE job_id = :jobId AND item_id = :itemId;
