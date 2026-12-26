SELECT
  (SELECT COUNT(*) FROM uploads WHERE user_id = :userId AND status = 'pending') AS pending,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND source_id = :sourceId AND status <> 'aborted') AS in_source,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND status = 'pending' AND image_owner IS NOT NULL
      AND json_extract(image_owner, '$.type') = :imageOwnerType::text
      AND json_extract(image_owner, '$.id') = :imageOwnerId::text) AS pending_images,
  (SELECT COUNT(*) FROM uploads
    WHERE user_id = :userId AND status = 'pending' AND attachment IS NOT NULL
      AND json_extract(attachment, '$.albumId') = :attachmentAlbumId::text) AS pending_attachments;
