SELECT id AS source_file_id, source_id, kind, object_key, cue_sheet_file_id
FROM source_files
WHERE source_id = :sourceId;
