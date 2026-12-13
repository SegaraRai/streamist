CREATE TABLE source_commits (
  source_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_summary TEXT NOT NULL,
  source_file_ids TEXT NOT NULL,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_id),
  UNIQUE (job_id)
);

CREATE TABLE deployment_readiness (
  capability TEXT PRIMARY KEY CHECK (capability IN ('mediaTransform')),
  state TEXT NOT NULL CHECK (state IN ('deploying', 'ready', 'degraded')),
  target_release_id TEXT NOT NULL,
  ready_release_id TEXT,
  message TEXT,
  started_at INTEGER NOT NULL,
  ready_at INTEGER,
  updated_at INTEGER NOT NULL
);
