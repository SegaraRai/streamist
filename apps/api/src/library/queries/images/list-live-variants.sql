SELECT id AS variant_id, object_key
FROM image_variants
WHERE image_id = :imageId;
