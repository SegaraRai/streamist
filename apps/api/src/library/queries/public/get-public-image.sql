SELECT object_key, media_type, NULL AS filename
FROM image_variants
WHERE id = :id;
