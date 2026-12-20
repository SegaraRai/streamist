SELECT d.item_id, d.slot, d.waiting_since, i.cloud_priority AS repair
FROM cloud_dispatch AS d
JOIN job_items AS i USING (item_id)
WHERE i.status = 'running'
ORDER BY d.waiting_since, d.item_id;
