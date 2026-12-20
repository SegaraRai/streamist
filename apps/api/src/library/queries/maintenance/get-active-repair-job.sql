SELECT
  MAX(job.job_id) AS jobId,
  COUNT(item.item_id) AS totalItems,
  COALESCE(SUM(CASE WHEN item.status = 'succeeded' THEN 1 ELSE 0 END), 0) AS completedItems,
  COALESCE(SUM(CASE WHEN item.status = 'failed' THEN 1 ELSE 0 END), 0) AS failedItems,
  COALESCE(SUM(CASE WHEN item.status = 'running' THEN 1 ELSE 0 END), 0) AS runningItems,
  COALESCE(SUM(CASE WHEN item.status = 'pending' THEN 1 ELSE 0 END), 0) AS pendingItems
FROM jobs AS job
JOIN job_items AS item ON item.job_id = job.job_id
WHERE json_extract(job.payload, '$.kind') = 'repair'
  AND job.status IN ('queued', 'running');
