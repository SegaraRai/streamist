SELECT variant.variant_id, variant.blob_object_key AS object_key
FROM image_variants AS variant
WHERE variant.image_id = :imageId AND EXISTS (
  SELECT 1 FROM entities AS variant_entity
  WHERE variant_entity.entity_type = 'imageVariant'
    AND variant_entity.entity_id = variant.variant_id AND variant_entity.deleted = 0
);
