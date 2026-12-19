SELECT image.image_id, image.owner_type, image.owner_id,
       json_extract(owner.payload, '$.userId') AS user_id,
       image.name, image.role, image.source_file_id, image.width, image.height,
       image.palette_algorithm, image.dominant_color, image.accent_color,
       image.palette_swatches_json, image.placeholder, image.created_at,
       entity.revision, entity.updated_at
FROM images AS image
JOIN entities AS owner
  ON owner.entity_type = image.owner_type AND owner.entity_id = image.owner_id
JOIN entities AS entity
  ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
WHERE entity.deleted = 0
  AND image.owner_id IN (SELECT value FROM json_each(:ownerIdsJson));
