UPDATE job_items
SET status = :status,
    payload = json_set(
      payload, '$.status', :status, '$.error', json(:errorJson),
      '$.updatedAt', :updatedAtIso
    ),
    lease_owner = NULL,
    lease_expires_at = NULL,
    updated_at = :updatedAt
WHERE job_id = :jobId
  AND item_id = :itemId
  AND status = 'running'
  AND lease_owner = :owner
  AND attempt = :fence;
