SELECT 1 AS present
FROM job_items AS i
LEFT JOIN cloud_dispatch AS d USING (item_id)
WHERE i.status = 'pending' AND i.cloud_priority IS NOT NULL AND d.item_id IS NULL
LIMIT 1;
