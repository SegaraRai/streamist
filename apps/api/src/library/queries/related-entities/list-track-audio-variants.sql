SELECT id, type, revision, updated_at
FROM records
WHERE id IN (
  SELECT id FROM audio_variants WHERE track_id IN (SELECT value FROM json_each(:idsJson))
);
