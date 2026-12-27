SELECT id, type, revision, updated_at
FROM records
WHERE id IN (
  SELECT id FROM tracks WHERE album_id IN (SELECT value FROM json_each(:idsJson))
);
