UPDATE records
SET revision = :revision, updated_at = :updatedAt
WHERE id = :id;
