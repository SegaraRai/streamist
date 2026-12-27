SELECT object_key, media_type, byte_size, crc32, created_at, track_id AS owner_id, format
FROM audio_variants
WHERE id = :id;
