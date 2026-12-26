SELECT COUNT(*) AS count
FROM entities
WHERE entity_type = 'attachment' AND deleted = 0
  AND json_extract(payload, '$.albumId') = :albumId::text;
