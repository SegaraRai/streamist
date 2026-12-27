SELECT COUNT(*) AS count
FROM (
  SELECT 1 FROM records
  WHERE deleted = 0
    AND type IN ('album', 'artist', 'attachment', 'image', 'playlist', 'tag', 'track')
  LIMIT :maxRows
);
