SELECT entity_id AS id, json_extract(payload, '$.name') AS name
FROM entities
WHERE entity_type = 'tag' AND deleted = 0;
