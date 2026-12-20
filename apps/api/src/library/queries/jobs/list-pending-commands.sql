SELECT command FROM job_commands
JOIN job_items USING (item_id)
WHERE job_commands.job_id = :jobId AND job_items.status = 'pending'
  AND (:itemIdsJson::text = '[]' OR item_id IN (SELECT value FROM json_each(:itemIdsJson)))
ORDER BY item_id;
