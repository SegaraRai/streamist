SELECT variant.variant_id, variant.track_id, variant.purpose, variant.format,
      variant.duration_ms, variant.blob_object_key AS object_key, blob.media_type,
      blob.byte_size, variant.created_at, entity.updated_at, entity.payload
FROM audio_variants AS variant
CROSS JOIN entities AS entity
  ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
WHERE entity.deleted = 0 AND variant.track_id IN (SELECT value FROM json_each(:idsJson))
ORDER BY variant.track_id, variant.purpose, variant.variant_id;
