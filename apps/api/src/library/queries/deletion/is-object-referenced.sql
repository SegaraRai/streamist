SELECT 1 AS present
FROM source_files AS source
CROSS JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
WHERE source.blob_object_key = :objectKey AND entity.deleted = 0
UNION ALL
SELECT 1 AS present
FROM audio_variants AS variant
CROSS JOIN entities AS entity
  ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
WHERE variant.blob_object_key = :objectKey AND entity.deleted = 0
UNION ALL
SELECT 1 AS present
FROM image_variants AS variant
CROSS JOIN entities AS entity
  ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
WHERE variant.blob_object_key = :objectKey AND entity.deleted = 0
LIMIT 1;
