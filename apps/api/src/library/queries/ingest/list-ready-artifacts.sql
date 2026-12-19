SELECT artifact_id
FROM artifacts
WHERE item_id = :itemId
  AND status = 'ready'
  AND object_key NOT IN (
    SELECT object_key
    FROM deletion_outbox
    WHERE reason IN (
      'duplicate_variant',
      'duplicate_image',
      'image_limit',
      'unusable_picture',
      'replaced_variant'
    )
  );
