UPDATE records
SET deleted = 1, revision = :revision, updated_at = :updatedAt
WHERE id = :id;
