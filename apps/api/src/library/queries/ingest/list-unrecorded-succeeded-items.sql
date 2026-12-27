SELECT ji.item_id, jc.command, j.executor
FROM job_items AS ji
JOIN job_commands AS jc ON jc.item_id = ji.item_id
JOIN jobs AS j ON j.job_id = ji.job_id
WHERE ji.status = 'succeeded'
  AND j.status IN ('succeeded', 'partially_succeeded')
  AND NOT EXISTS (SELECT 1 FROM ingest_expectations AS e WHERE e.item_id = ji.item_id)
LIMIT :limit;
