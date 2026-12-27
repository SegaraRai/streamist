SELECT
  (SELECT COUNT(*) FROM uploads WHERE user_id = :userId AND completed_at IS NULL) AS pending,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND source_id = :sourceId) AS in_source,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND completed_at IS NULL AND image_owner IS NOT NULL
      AND json_extract(image_owner, '$.type') = :imageOwnerType::text
      AND json_extract(image_owner, '$.id') = :imageOwnerId::text) AS pending_images,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND completed_at IS NULL AND attachment IS NOT NULL
      AND json_extract(attachment, '$.albumId') = :attachmentAlbumId::text) AS pending_attachments;
