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
    updated_at = :updatedAt
WHERE item_id = :itemId;
