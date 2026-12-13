CREATE TABLE deployment_releases (
  component TEXT PRIMARY KEY,
  release_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  deployed_at INTEGER NOT NULL
);
