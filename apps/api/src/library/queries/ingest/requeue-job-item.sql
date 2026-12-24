-- An item that waits or runs is left alone: it makes its outputs again anyway.
UPDATE job_items
SET status = 'pending',
    payload = json_set(
      payload,
      '$.status',
      'pending',
      '$.error',
      json('null'),
      '$.updatedAt',
      :updatedAtIso::text
    ),
    lease_owner = NULL,
    lease_expires_at = NULL,
    cloud_retries = 0,
    updated_at = :updatedAt
WHERE item_id = :itemId AND status NOT IN ('pending', 'running')
RETURNING item_id;
