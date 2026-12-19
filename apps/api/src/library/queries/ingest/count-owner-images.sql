SELECT COUNT(*) AS count
FROM images AS image
JOIN entities AS entity
  ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
WHERE image.owner_type = :ownerType
  AND image.owner_id = :ownerId
  AND entity.deleted = 0;
