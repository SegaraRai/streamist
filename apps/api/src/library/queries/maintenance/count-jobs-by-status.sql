SELECT status, COUNT(*) AS count
FROM jobs
GROUP BY status;
