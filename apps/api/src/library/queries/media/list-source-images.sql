SELECT image.id
FROM images AS image
JOIN source_files AS source ON source.id = image.source_file_id
WHERE image.source_file_id = :sourceFileId AND source.kind = 'image';
