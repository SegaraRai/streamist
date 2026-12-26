SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE deleted = 0
  AND entity_type IN ('album', 'artist', 'attachment', 'image', 'playlist', 'tag', 'track')
ORDER BY revision, entity_id;
