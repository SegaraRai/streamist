DELETE FROM image_variants
WHERE blob_object_key = :objectKey
  AND EXISTS (
    SELECT 1
    FROM entities
    WHERE entity_type = 'imageVariant'
      AND entity_id = image_variants.variant_id
      AND deleted = 1
  );
