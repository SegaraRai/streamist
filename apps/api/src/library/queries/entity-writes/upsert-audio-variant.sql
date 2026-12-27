INSERT INTO audio_variants(
  variant_id, user_id, track_id, purpose, format, blob_object_key,
  duration_ms, created_at
) VALUES (
  :variantId, :userId, :trackId, :purpose, :format, :blobObjectKey,
  :durationMs, :createdAt
)
ON CONFLICT(variant_id) DO UPDATE SET
  user_id = excluded.user_id,
  track_id = excluded.track_id,
  purpose = excluded.purpose,
  format = excluded.format,
  blob_object_key = excluded.blob_object_key,
  duration_ms = excluded.duration_ms;
