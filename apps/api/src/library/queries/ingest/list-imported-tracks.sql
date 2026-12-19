SELECT
  track.entity_type,
  track.entity_id,
  track.payload,
  track.revision,
  track.updated_at
FROM entities AS track
JOIN source_files AS source_file
  ON source_file.source_file_id = json_extract(track.payload, '$.sourceFileId')
WHERE track.entity_type = 'track'
  AND track.deleted = 0
  AND json_extract(track.payload, '$.albumId') = :albumId::text
  AND source_file.source_id = :sourceId;
