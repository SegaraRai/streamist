SELECT a.object_key, a.item_id, ji.status AS item_status, j.status AS job_status
FROM artifacts AS a
JOIN job_items AS ji ON ji.item_id = a.item_id
JOIN jobs AS j ON j.job_id = ji.job_id
WHERE a.status = 'ready'
  AND a.object_key IS NOT NULL
  AND a.object_key NOT IN (
    SELECT object_key
    FROM deletion_outbox
    WHERE reason IN (
      'duplicate_variant',
      'duplicate_image',
      'image_limit',
      'unusable_picture',
      'replaced_variant'
    )
  )
  AND a.object_key NOT IN (SELECT object_key FROM trash_objects);
