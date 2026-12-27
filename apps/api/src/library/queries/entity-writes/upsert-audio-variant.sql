INSERT INTO audio_variants(
  id, track_id, purpose, format, object_key, media_type, byte_size, sha256, crc32, duration_ms,
  created_at
) VALUES (
  :id, :trackId, :purpose, :format, :objectKey, :mediaType, :byteSize, :sha256, :crc32,
  :durationMs, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  track_id = excluded.track_id,
  purpose = excluded.purpose,
  format = excluded.format,
  object_key = excluded.object_key,
  media_type = excluded.media_type,
  byte_size = excluded.byte_size,
  sha256 = excluded.sha256,
  crc32 = excluded.crc32,
  duration_ms = excluded.duration_ms;
