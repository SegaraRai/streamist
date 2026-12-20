SELECT d.item_id, i.job_id, d.token, i.lease_owner, i.lease_expires_at,
       i.attempt, i.cloud_retries, d.expires_at
FROM cloud_dispatch AS d
JOIN job_items AS i USING (item_id)
WHERE d.checked_at <= :cutoff AND i.status IN ('pending', 'running')
ORDER BY d.checked_at
LIMIT 64;
