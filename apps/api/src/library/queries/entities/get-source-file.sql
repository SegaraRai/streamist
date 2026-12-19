SELECT source.source_file_id, source.source_id, source.user_id, source.kind,
       source.filename, source.parent_source_file_id, source.cue_sheet_file_id,
       source.cue_file_index, source.cue_file_name, source.blob_object_key AS object_key,
       COALESCE(blob.media_type, 'application/octet-stream') AS media_type,
       COALESCE(blob.byte_size, 0) AS byte_size, blob.sha256, blob.crc32,
       source.media_info_json, source.created_at
FROM source_files AS source
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
LEFT JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
WHERE entity.deleted = 0 AND source.source_file_id = :sourceFileId;
