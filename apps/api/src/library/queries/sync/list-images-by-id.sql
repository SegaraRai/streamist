SELECT image_id AS id, owner_type, owner_id
FROM images
WHERE image_id = :imageId;
