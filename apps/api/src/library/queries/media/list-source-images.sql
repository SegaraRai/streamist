SELECT image.image_id AS id
FROM images AS image
JOIN source_files AS source ON source.source_file_id = image.source_file_id
WHERE image.source_file_id = :sourceFileId AND source.kind = 'image' AND image.image_id IS NOT NULL;
