SELECT COUNT(*) AS total, COALESCE(SUM(i.cloud_priority), 0) AS repairs
FROM cloud_dispatch AS d
JOIN job_items AS i USING (item_id);
