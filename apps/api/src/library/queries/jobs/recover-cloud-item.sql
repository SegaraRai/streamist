UPDATE job_items
SET status = :status, lease_owner = NULL, lease_expires_at = NULL,
    cloud_retries = cloud_retries + 1, updated_at = :now,
    payload = json_set(payload, '$.status', :status, '$.updatedAt', :updatedAtIso::text, '$.error', json(:errorJson))
WHERE item_id = :itemId AND status = :previousStatus AND lease_owner IS json_extract(:leaseJson, '$.owner')
  AND attempt = :fence AND lease_expires_at IS json_extract(:leaseJson, '$.expiresAt')
  AND EXISTS (SELECT 1 FROM cloud_dispatch WHERE item_id = :itemId AND token = :token)
RETURNING item_id;
