SELECT blob.object_key, blob.media_type
FROM audio_variants AS variant
JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
JOIN entities AS entity
  ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
WHERE variant.variant_id = :id AND entity.deleted = 0
UNION ALL
SELECT blob.object_key, blob.media_type
FROM image_variants AS variant
JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
JOIN entities AS entity
  ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
WHERE variant.variant_id = :id AND entity.deleted = 0
LIMIT 1;
