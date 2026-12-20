SELECT entity.entity_id AS id
FROM source_files AS audio
JOIN entities AS entity
  ON entity.entity_type = 'track' AND entity.deleted = 0
  AND json_extract(entity.payload, '$.sourceFileId') = audio.source_file_id
WHERE audio.cue_sheet_file_id = :sourceFileId;
