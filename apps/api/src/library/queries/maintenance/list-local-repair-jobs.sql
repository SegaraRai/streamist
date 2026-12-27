SELECT DISTINCT item.job_id
FROM job_items AS item
JOIN jobs AS job ON job.job_id = item.job_id
WHERE job.kind = 'repair' AND job.executor = 'local' AND item.status = 'pending'
ORDER BY item.job_id;
