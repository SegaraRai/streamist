SELECT json_extract(payload, '$.sourceFileId') AS id
FROM entities
WHERE entity_type = 'track' AND entity_id = :trackId;
