SELECT json_extract(payload, '$.createdAt') AS created_at
FROM entities
WHERE entity_type = 'source' AND entity_id = :sourceId AND deleted = 0;
