SELECT artifact.object_key, artifact.item_id, item.status AS item_status, job.status AS job_status
FROM artifacts AS artifact
JOIN job_items AS item ON item.item_id = artifact.item_id
JOIN jobs AS job ON job.job_id = item.job_id
WHERE artifact.object_key > :after
  AND artifact.object_key <= :upTo
  AND artifact.status = 'ready'
  AND NOT EXISTS (SELECT 1 FROM source_files WHERE object_key = artifact.object_key)
  AND NOT EXISTS (SELECT 1 FROM audio_variants WHERE object_key = artifact.object_key)
  AND NOT EXISTS (SELECT 1 FROM image_variants WHERE object_key = artifact.object_key)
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
  );
