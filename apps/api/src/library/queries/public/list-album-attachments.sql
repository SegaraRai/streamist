SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE entity_type = 'attachment' AND deleted = 0
  AND json_extract(payload, '$.albumId') = :albumId::text
ORDER BY revision, entity_id;
