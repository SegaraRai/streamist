-- Each object is looked up by its key: a list of every discarded object would be made again for
-- each file that finishes.
SELECT artifact.artifact_id
FROM artifacts AS artifact
WHERE artifact.item_id = :itemId
  AND artifact.status = 'ready'
  AND artifact.object_key IS NOT NULL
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
  );
