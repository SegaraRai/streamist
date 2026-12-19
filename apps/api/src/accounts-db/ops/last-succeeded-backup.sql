SELECT MAX(finished_at) AS finished_at
FROM backup_runs
WHERE finished_at IS NOT NULL AND error IS NULL AND failures = '[]';
