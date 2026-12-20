SELECT entity_type, entity_id, payload, revision, updated_at FROM entities
WHERE deleted = 0 AND entity_type IN (SELECT value FROM json_each(:typesJson));
