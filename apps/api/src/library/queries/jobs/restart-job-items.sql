UPDATE job_items
SET status = 'pending',
    payload = json_set(payload, '$.status', 'pending', '$.error', json('null'), '$.updatedAt', :updatedAtIso::text),
    lease_owner = NULL, lease_expires_at = NULL, cloud_retries = 0, updated_at = :now
WHERE job_id = :jobId AND status IN (SELECT value FROM json_each(:statusesJson))
  AND (:itemIdsJson::nullable(text) IS NULL OR item_id IN (SELECT value FROM json_each(:itemIdsJson::nullable(text))));
