-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT image.image_id, source.user_id, image.name,
      image.source_file_id, source.blob_object_key AS object_key,
      COALESCE(
        image.image_id IN (
          SELECT json_extract(command.command, '$.inspectPlan.imageId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
            AND json_extract(command.command, '$.inspectPlan.kind') = 'image'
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
  AND (image.placeholder IS NULL OR json_extract(source.media_info_json, '$.image') IS NULL)
ORDER BY image.image_id;
