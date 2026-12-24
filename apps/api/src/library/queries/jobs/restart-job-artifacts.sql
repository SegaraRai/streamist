UPDATE artifacts
SET status = 'planned', object_key = NULL, checksum = NULL,
    payload = json_set(payload, '$.status', 'planned', '$.objectKey', json('null'),
                       '$.error', json('null'), '$.updatedAt', :updatedAtIso::text),
    updated_at = :now
WHERE item_id IN (
  SELECT item_id FROM job_items
  WHERE job_id = :jobId AND status = 'pending'
    AND (:itemIdsJson::nullable(text) IS NULL OR item_id IN (SELECT value FROM json_each(:itemIdsJson::nullable(text))))
);
