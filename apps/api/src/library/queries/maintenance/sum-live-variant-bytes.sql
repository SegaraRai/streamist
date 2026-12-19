SELECT COALESCE(SUM(byte_size), 0) AS bytes
FROM media_blobs
WHERE object_key IN (
  SELECT variant.blob_object_key
  FROM audio_variants AS variant
  JOIN entities AS entity
    ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
  WHERE entity.deleted = 0
  UNION ALL
  SELECT variant.blob_object_key
  FROM image_variants AS variant
  JOIN entities AS entity
    ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
  WHERE entity.deleted = 0
);
