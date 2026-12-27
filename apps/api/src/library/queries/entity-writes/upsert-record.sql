INSERT INTO records(id, type, revision, deleted, updated_at)
VALUES (:id, :type, :revision, 0, :updatedAt)
ON CONFLICT(id) DO UPDATE SET
  revision = excluded.revision,
  deleted = 0,
  updated_at = excluded.updated_at;
