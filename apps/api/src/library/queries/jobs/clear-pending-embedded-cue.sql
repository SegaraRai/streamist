UPDATE job_items
SET payload = json_remove(payload, '$.pendingEmbeddedCue')
WHERE job_id = :jobId AND item_id = :itemId;
