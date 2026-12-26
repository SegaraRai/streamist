SELECT entity_id AS attachment_id, CAST(json_extract(payload, '$.albumId') AS TEXT) AS album_id
FROM entities
WHERE entity_type = 'attachment' AND deleted = 0;
