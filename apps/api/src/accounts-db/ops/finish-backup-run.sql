UPDATE backup_runs
SET finished_at = :finishedAt, libraries = :libraries, failures = :failures, error = :error
WHERE generation = :generation;
