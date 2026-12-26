SELECT source.source_file_id, source.kind, source.filename,
      source.blob_object_key AS object_key,
      COALESCE(blob.media_type, 'application/octet-stream') AS media_type,
      COALESCE(blob.byte_size, 0) AS byte_size, source.media_info_json, source.created_at,
      entity.updated_at, entity.payload,
      cue.source_file_id AS cue_id, cue.filename AS cue_filename,
      cue.blob_object_key AS cue_object_key, COALESCE(cue_blob.byte_size, 0) AS cue_byte_size
FROM source_files AS source
CROSS JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
LEFT JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
LEFT JOIN source_files AS cue ON cue.source_file_id = source.cue_sheet_file_id
LEFT JOIN media_blobs AS cue_blob ON cue_blob.object_key = cue.blob_object_key
WHERE entity.deleted = 0 AND source.source_file_id IN (
  SELECT json_extract(payload, '$.sourceFileId') FROM entities
  WHERE entity_type = 'track' AND entity_id IN (SELECT value FROM json_each(:idsJson))
  UNION ALL
  SELECT source_file_id FROM images WHERE owner_id IN (SELECT value FROM json_each(:idsJson))
  UNION ALL
  SELECT json_extract(payload, '$.sourceFileId') FROM entities
  WHERE entity_type = 'attachment' AND deleted = 0
    AND json_extract(payload, '$.albumId') IN (SELECT value FROM json_each(:idsJson))
);
