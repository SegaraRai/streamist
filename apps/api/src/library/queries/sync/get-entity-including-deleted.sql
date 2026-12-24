SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE entity_type = :entityType AND entity_id = :entityId
LIMIT 1;
