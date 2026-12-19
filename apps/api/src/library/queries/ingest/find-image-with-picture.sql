SELECT
  entity.entity_type,
  entity.entity_id,
  entity.payload,
  entity.revision,
  entity.updated_at
FROM images AS image
JOIN entities AS entity
  ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
JOIN source_files AS source
  ON source.source_file_id = image.source_file_id AND source.kind = 'image'
JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
WHERE image.owner_type = :ownerType
  AND image.owner_id = :ownerId
  AND image.image_id != :imageId
  AND entity.deleted = 0
  AND blob.sha256 = :sha256
ORDER BY image.image_id
LIMIT 1;
