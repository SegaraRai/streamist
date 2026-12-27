UPDATE entities
SET deleted = 1, revision = :revision, updated_at = :updatedAt
WHERE entity_type = :entityType AND entity_id = :entityId;
