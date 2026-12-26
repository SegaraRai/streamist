SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE deleted = 0
  AND entity_type IN ('album', 'artist', 'attachment', 'image', 'playlist', 'tag', 'track')
  AND entity_id IN (SELECT value FROM json_each(:idsJson))
ORDER BY revision, entity_id;
