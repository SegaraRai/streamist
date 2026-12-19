SELECT image_id AS id, owner_type, owner_id
FROM images
WHERE source_file_id = :sourceFileId;
