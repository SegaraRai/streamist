SELECT DISTINCT item.job_id
FROM job_items AS item
JOIN job_commands AS command ON command.item_id = item.item_id
JOIN jobs AS job ON job.job_id = item.job_id
WHERE json_extract(job.payload, '$.kind') = 'repair'
  AND item.status = 'pending'
  AND json_extract(command.command, '$.executor') = 'local'
ORDER BY item.job_id;
