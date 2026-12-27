SELECT id, type, revision, updated_at
FROM records
WHERE id IN (
  SELECT album_id FROM album_credits WHERE artist_id IN (SELECT value FROM json_each(:idsJson))
  UNION
  SELECT track_id FROM track_credits WHERE artist_id IN (SELECT value FROM json_each(:idsJson))
);
