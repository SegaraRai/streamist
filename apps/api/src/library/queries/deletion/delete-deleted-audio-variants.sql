DELETE FROM audio_variants
WHERE blob_object_key = :objectKey
  AND EXISTS (
    SELECT 1
    FROM entities
    WHERE entity_type = 'audioVariant'
      AND entity_id = audio_variants.variant_id
      AND deleted = 1
  );
