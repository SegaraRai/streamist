SELECT source.id AS source_file_id, source.kind, source.filename, source.object_key, source.media_type,
  source.byte_size, source.media_info_json, source.created_at, record.updated_at,
  cue.id AS cue_id, cue.filename AS cue_filename, cue.object_key AS cue_object_key,
  COALESCE(cue.byte_size, 0) AS cue_byte_size
FROM source_files AS source
JOIN records AS record ON record.id = source.id
LEFT JOIN source_files AS cue ON cue.id = source.cue_sheet_file_id;
