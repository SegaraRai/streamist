SELECT entity_id AS id
FROM entities
WHERE entity_type = 'track'
  AND deleted = 0
  AND json_extract(payload, '$.sourceFileId') = :sourceFileId::text;
