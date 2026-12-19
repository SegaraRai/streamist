SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE deleted = 0
  AND (entity_type, entity_id) IN (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
    FROM json_each(:keysJson)
  );
