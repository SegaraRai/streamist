SELECT command.command, job.executor
FROM job_commands AS command
JOIN job_items AS item ON item.item_id = command.item_id
JOIN jobs AS job ON job.job_id = command.job_id
WHERE command.job_id = :jobId AND item.status = 'pending'
  AND (:itemIdsJson::nullable(text) IS NULL OR command.item_id IN (SELECT value FROM json_each(:itemIdsJson::nullable(text))))
ORDER BY command.item_id;
