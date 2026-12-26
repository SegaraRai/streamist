SELECT blob.object_key, blob.media_type, blob.byte_size, blob.crc32, blob.created_at,
    COALESCE(
      (SELECT CAST(json_extract(attachment.payload, '$.name') AS TEXT) FROM entities AS attachment
        WHERE attachment.entity_type = 'attachment' AND attachment.deleted = 0
          AND json_extract(attachment.payload, '$.sourceFileId') = +media.source_file_id),
      media.filename
    ) AS filename
FROM source_files AS media
JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = media.source_file_id
WHERE media.source_file_id = :id AND entity.deleted = 0;
