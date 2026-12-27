SELECT id, image_id, purpose, format, object_key, media_type, byte_size, sha256, crc32, width, height,
  created_at
FROM image_variants
WHERE id IN (SELECT value FROM json_each(:idsJson));
