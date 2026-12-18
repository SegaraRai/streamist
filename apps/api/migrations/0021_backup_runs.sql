-- Each daily backup, so that the instance owner sees one that failed or never finished. A run
-- without finished_at was stopped before it could record its outcome.
CREATE TABLE IF NOT EXISTS backup_runs (
  generation TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  -- The libraries written, and why each other one was not.
  libraries INTEGER NOT NULL DEFAULT 0,
  failures TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(failures)),
  -- Why the run stopped before it backed up every library.
  error TEXT
);
CREATE INDEX IF NOT EXISTS backup_runs_started ON backup_runs(started_at);
