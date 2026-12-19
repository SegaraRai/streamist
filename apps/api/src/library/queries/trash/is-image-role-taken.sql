SELECT 1 AS present
FROM images AS image
JOIN entities AS entity
  ON entity.entity_type = 'image'
 AND entity.entity_id = image.image_id
 AND entity.deleted = 0
WHERE image.owner_type = :ownerType
  AND image.owner_id = :ownerId
  AND image.role = :role
LIMIT 1;
