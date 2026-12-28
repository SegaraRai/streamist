SELECT artifact.item_id
FROM artifacts AS artifact
WHERE artifact.object_key = :objectKey
  AND artifact.status = 'ready'
  AND NOT EXISTS (
    SELECT 1
    FROM deletion_outbox AS deletion
    WHERE deletion.object_key = artifact.object_key
      AND deletion.reason IN (
        'duplicate_variant',
        'duplicate_image',
        'image_limit',
        'unusable_picture',
        'replaced_variant'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM trash_objects AS trashed WHERE trashed.object_key = artifact.object_key
  )
LIMIT 1;
