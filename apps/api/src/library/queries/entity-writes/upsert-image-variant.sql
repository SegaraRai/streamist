INSERT INTO image_variants(
  id, image_id, purpose, format, object_key, media_type, byte_size, sha256, crc32, width,
  height, created_at
) VALUES (
  :id, :imageId, :purpose, :format, :objectKey, :mediaType, :byteSize, :sha256, :crc32, :width,
  :height, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  image_id = excluded.image_id,
  purpose = excluded.purpose,
  format = excluded.format,
  object_key = excluded.object_key,
  media_type = excluded.media_type,
  byte_size = excluded.byte_size,
  sha256 = excluded.sha256,
  crc32 = excluded.crc32,
  width = excluded.width,
  height = excluded.height;
