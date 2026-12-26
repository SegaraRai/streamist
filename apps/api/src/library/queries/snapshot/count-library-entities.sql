SELECT COUNT(*) AS count
FROM (
  SELECT 1 FROM entities
  WHERE deleted = 0
    AND entity_type IN ('album', 'artist', 'attachment', 'image', 'playlist', 'tag', 'track')
  LIMIT :maxRows
);
