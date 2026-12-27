SELECT id, track_id, purpose, format, object_key, media_type, byte_size, sha256, crc32, duration_ms,
  created_at
FROM audio_variants
WHERE id IN (SELECT value FROM json_each(:idsJson));
