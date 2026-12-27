-- An item that waits or runs is left alone: it makes its outputs again anyway.
UPDATE job_items
SET status = 'pending', error_json = NULL, lease_owner = NULL, lease_expires_at = NULL,
    cloud_retries = 0, updated_at = :now
WHERE item_id = :itemId AND status NOT IN ('pending', 'running')
RETURNING item_id;
