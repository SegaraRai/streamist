SELECT object_key, media_type, byte_size, crc32, created_at, image_id AS owner_id, format, width
FROM image_variants
WHERE id = :id;
