SELECT image.image_id, source.user_id, image.name,
      image.source_file_id, source.blob_object_key AS object_key,
      EXISTS (
        SELECT 1 FROM job_commands AS command
          JOIN job_items AS item ON item.item_id = command.item_id
         WHERE item.status IN ('pending', 'running')
           AND json_extract(command.command, '$.inspectPlan.kind') = 'image'
           AND json_extract(command.command, '$.inspectPlan.imageId') = image.image_id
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
