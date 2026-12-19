SELECT
  entity.entity_type,
  entity.entity_id,
  entity.payload,
  entity.revision,
  entity.updated_at
FROM images AS image
JOIN entities AS entity
  ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
WHERE image.owner_type = :ownerType
  AND image.owner_id = :ownerId
  AND image.role = :role
  AND image.image_id != :imageId
  AND entity.deleted = 0;
