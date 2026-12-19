SELECT byte_size, crc32
FROM media_blobs
WHERE object_key = :objectKey;
