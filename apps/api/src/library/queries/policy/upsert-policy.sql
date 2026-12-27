INSERT INTO library_policy(singleton, text, version, updated_at)
VALUES (1, :text, :version, :updatedAt)
ON CONFLICT(singleton) DO UPDATE SET
  text = excluded.text,
  version = excluded.version,
  updated_at = excluded.updated_at;
