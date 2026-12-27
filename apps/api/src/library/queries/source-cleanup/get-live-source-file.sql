SELECT source_id, kind, object_key, cue_sheet_file_id
FROM source_files
WHERE id = :sourceFileId;
