SELECT variant.variant_id, variant.user_id, variant.track_id, variant.purpose,
       variant.format, variant.duration_ms, variant.blob_object_key AS object_key,
       blob.media_type, blob.byte_size, blob.sha256, blob.crc32, variant.created_at
FROM audio_variants AS variant
JOIN entities AS entity
  ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
WHERE entity.deleted = 0 AND variant.variant_id = :variantId;
