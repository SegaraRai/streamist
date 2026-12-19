UPDATE artifacts
SET status = 'planned',
    object_key = NULL,
    checksum = NULL,
    payload = json_set(
      payload,
      '$.status',
      'planned',
      '$.objectKey',
      json('null'),
      '$.error',
      json('null'),
      '$.updatedAt',
      :updatedAtIso::text
    ),
    updated_at = :updatedAt
WHERE item_id = :itemId;
