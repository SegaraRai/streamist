SELECT id, source_id, kind, filename, object_key, media_type, byte_size, sha256, crc32,
  parent_source_file_id, cue_sheet_file_id, cue_file_index, cue_file_name, media_info_json, created_at
FROM source_files
WHERE id IN (SELECT value FROM json_each(:idsJson));
