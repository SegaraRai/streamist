UPDATE job_items
SET status = 'pending', error_json = NULL, pending_cue_json = NULL,
    lease_owner = NULL, lease_expires_at = NULL, cloud_retries = 0, updated_at = :now
WHERE job_id = :jobId AND item_id = :itemId
RETURNING item_id;
