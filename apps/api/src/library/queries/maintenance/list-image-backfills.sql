-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT image.id AS image_id, image.name, image.source_file_id, source.object_key,
      COALESCE(
        image.id IN (
          SELECT json_extract(command.command, '$.inspectPlan.imageId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
            AND json_extract(command.command, '$.inspectPlan.kind') = 'image'
        ),
        FALSE
      ) AS queued
FROM images AS image
JOIN source_files AS source ON source.id = image.source_file_id
WHERE source.object_key IS NOT NULL
  AND (image.placeholder IS NULL OR json_extract(source.media_info_json, '$.image') IS NULL)
ORDER BY image.id;
