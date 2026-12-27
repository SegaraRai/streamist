-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT image.id AS image_id, image.name, image.width, image.source_file_id, file.object_key,
      (
        SELECT json_group_array(variant.width) FROM image_variants AS variant
        WHERE variant.image_id = image.id
      ) AS widths,
      COALESCE(
        image.id IN (
          SELECT json_extract(command.command, '$.imageRefreshPlan.imageId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
        ),
        FALSE
      ) AS queued
FROM images AS image
JOIN source_files AS file ON file.id = image.source_file_id
WHERE file.object_key IS NOT NULL
ORDER BY image.id;
