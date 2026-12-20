SELECT 1 AS present FROM entities
WHERE entity_type = :entityType AND entity_id = :entityId AND deleted = 0
LIMIT 1;
