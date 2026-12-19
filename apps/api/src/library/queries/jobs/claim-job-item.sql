UPDATE job_items
SET status = 'running',
    payload = json_set(payload, '$.status', 'running', '$.updatedAt', :updatedAtIso),
    lease_owner = :owner,
    lease_expires_at = :leaseExpiresAt,
    attempt = attempt + 1,
    updated_at = :now
WHERE job_id = :jobId
  AND item_id = :itemId
  AND (
    status = 'pending'
    OR (status = 'running' AND lease_expires_at < :now)
  )
RETURNING item_id;
