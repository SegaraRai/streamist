-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT image.image_id, source.user_id, image.name,
      image.width, image.source_file_id, source.blob_object_key AS object_key,
      (
        SELECT json_group_array(variant.width)
        FROM image_variants AS variant
        WHERE variant.image_id = image.image_id AND EXISTS (
          SELECT 1 FROM entities AS variant_entity
          WHERE variant_entity.entity_type = 'imageVariant'
            AND variant_entity.entity_id = variant.variant_id AND variant_entity.deleted = 0
        )
      ) AS widths,
      COALESCE(
        image.image_id IN (
          SELECT json_extract(command.command, '$.imageRefreshPlan.imageId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
        ),
        FALSE
      ) AS queued
FROM images AS image
JOIN entities AS entity
  ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
  AND entity.deleted = 0
JOIN source_files AS source ON source.source_file_id = image.source_file_id
JOIN entities AS source_entity
  ON source_entity.entity_type = 'sourceFile'
  AND source_entity.entity_id = source.source_file_id
  AND source_entity.deleted = 0
WHERE source.blob_object_key IS NOT NULL
ORDER BY image.image_id;
