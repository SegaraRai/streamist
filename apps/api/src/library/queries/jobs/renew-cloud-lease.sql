UPDATE job_items
SET lease_expires_at = :expiresAt
WHERE item_id = :itemId AND status = 'running' AND lease_owner = :owner AND attempt = :fence
RETURNING item_id;
