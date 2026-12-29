INSERT INTO backup_runs (generation, started_at)
SELECT :generation, :startedAt
WHERE NOT EXISTS (
  SELECT 1 FROM backup_runs WHERE finished_at IS NULL AND started_at > :stoppedBefore
)
RETURNING generation;
