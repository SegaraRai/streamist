SELECT entity_id,
  json_extract(payload, '$.lyrics') AS lyrics,
  coalesce(json_extract(payload, '$.comment'), '') <> '' AS has_comment,
  json_remove(json_extract(payload, '$.sourceTags'), '$.comment') AS source_tags
FROM entities
WHERE entity_type = 'track'
  AND deleted = 0
  AND entity_id IN (SELECT value FROM json_each(:idsJson));
