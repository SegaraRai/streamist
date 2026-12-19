UPDATE entities
SET revision = :revision, updated_at = :updatedAt
WHERE entity_type = :entityType AND entity_id = :entityId;
