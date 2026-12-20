SELECT
  entity_id AS id,
  CAST(json_extract(payload, '$.name') AS TEXT) AS name,
  CAST(json_extract(payload, '$.aliases') AS TEXT) AS aliases
FROM entities
WHERE entity_type = 'artist' AND deleted = 0 AND payload IS NOT NULL AND json_extract(payload, '$.name') IS NOT NULL;
