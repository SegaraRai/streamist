SELECT variant.id AS variant_id, variant.track_id, variant.purpose, variant.format, variant.duration_ms,
  variant.object_key, variant.media_type, variant.byte_size, variant.created_at, record.updated_at
FROM audio_variants AS variant
JOIN records AS record ON record.id = variant.id
WHERE variant.track_id IN (SELECT value FROM json_each(:idsJson))
ORDER BY variant.track_id, variant.purpose, variant.id;
