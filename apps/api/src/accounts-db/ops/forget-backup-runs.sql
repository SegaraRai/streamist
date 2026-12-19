DELETE FROM backup_runs
WHERE started_at < :before;
