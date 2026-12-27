SELECT c.command, 'cloud' AS executor
FROM job_items AS i
JOIN job_commands AS c USING (item_id)
LEFT JOIN cloud_dispatch AS d USING (item_id)
WHERE i.status = 'pending' AND i.cloud_priority = :priority AND d.item_id IS NULL
ORDER BY i.item_id
LIMIT :count;
