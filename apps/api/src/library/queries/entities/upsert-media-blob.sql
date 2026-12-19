INSERT INTO media_blobs(
  object_key, media_type, byte_size, sha256, crc32, created_at, updated_at
) VALUES (:objectKey, :mediaType, :byteSize, :sha256, :crc32, :createdAt, :updatedAt)
ON CONFLICT(object_key) DO UPDATE SET
  media_type = excluded.media_type,
  byte_size = excluded.byte_size,
  sha256 = COALESCE(excluded.sha256, media_blobs.sha256),
  crc32 = COALESCE(excluded.crc32, media_blobs.crc32),
  updated_at = excluded.updated_at;
