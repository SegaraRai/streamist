SELECT media.object_key, media.media_type, media.byte_size, media.crc32, media.created_at,
  COALESCE(
    (SELECT attachment.name FROM attachments AS attachment WHERE attachment.source_file_id = media.id),
    media.filename
  ) AS filename
FROM source_files AS media
WHERE media.id = :id AND media.object_key IS NOT NULL;
