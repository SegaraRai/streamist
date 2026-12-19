SELECT track.payload
FROM entities AS track
JOIN source_files AS source_file
  ON source_file.source_file_id = json_extract(track.payload, '$.sourceFileId')
JOIN entities AS source_entity
  ON source_entity.entity_type = 'sourceFile'
  AND source_entity.entity_id = source_file.source_file_id
WHERE track.entity_type = 'track'
  AND track.deleted = 0
  AND source_entity.deleted = 0
  AND source_file.source_id = :sourceId
LIMIT 1;
