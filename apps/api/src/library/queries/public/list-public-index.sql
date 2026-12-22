SELECT entity_type, entity_id, payload, revision, updated_at
FROM entities
WHERE deleted = 0 AND entity_type IN ('album', 'artist', 'playlist', 'tag', 'track');
