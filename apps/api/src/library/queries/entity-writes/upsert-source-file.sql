INSERT INTO source_files(
  id, source_id, kind, filename, object_key, media_type, byte_size, sha256, crc32,
  parent_source_file_id, cue_sheet_file_id, cue_file_index, cue_file_name, media_info_json,
  created_at
) VALUES (
  :id, :sourceId, :kind, :filename, :objectKey, :mediaType, :byteSize, :sha256, :crc32,
  :parentSourceFileId, :cueSheetFileId, :cueFileIndex, :cueFileName, :mediaInfoJson, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  source_id = excluded.source_id,
  kind = excluded.kind,
  filename = excluded.filename,
  object_key = excluded.object_key,
  media_type = excluded.media_type,
  byte_size = excluded.byte_size,
  sha256 = COALESCE(excluded.sha256, source_files.sha256),
  crc32 = COALESCE(excluded.crc32, source_files.crc32),
  parent_source_file_id = excluded.parent_source_file_id,
  cue_sheet_file_id = excluded.cue_sheet_file_id,
  cue_file_index = excluded.cue_file_index,
  cue_file_name = excluded.cue_file_name,
  media_info_json = excluded.media_info_json;
