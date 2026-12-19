SELECT generation, started_at, finished_at, libraries, failures, error
FROM backup_runs
ORDER BY started_at DESC
LIMIT 1;
