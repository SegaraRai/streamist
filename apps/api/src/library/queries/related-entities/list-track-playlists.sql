SELECT id, type, revision, updated_at
FROM records
WHERE id IN (
  SELECT playlist_id FROM playlist_entries WHERE track_id IN (SELECT value FROM json_each(:idsJson))
);
