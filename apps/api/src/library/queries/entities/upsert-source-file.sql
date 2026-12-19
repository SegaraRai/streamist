INSERT INTO source_files(
  source_file_id, source_id, user_id, kind, filename, blob_object_key,
  parent_source_file_id, cue_sheet_file_id, cue_file_index, cue_file_name,
  media_info_json, created_at
) VALUES (
  :sourceFileId, :sourceId, :userId, :kind, :filename, :blobObjectKey,
  :parentSourceFileId, :cueSheetFileId, :cueFileIndex, :cueFileName,
  :mediaInfoJson, :createdAt
)
ON CONFLICT(source_file_id) DO UPDATE SET
  source_id = excluded.source_id,
  user_id = excluded.user_id,
  kind = excluded.kind,
  filename = excluded.filename,
  blob_object_key = excluded.blob_object_key,
  parent_source_file_id = excluded.parent_source_file_id,
  cue_sheet_file_id = excluded.cue_sheet_file_id,
  cue_file_index = excluded.cue_file_index,
  cue_file_name = excluded.cue_file_name,
  media_info_json = excluded.media_info_json;
