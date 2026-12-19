INSERT INTO upload_parts (source_file_id, part_number, etag, byte_size, updated_at)
VALUES (:sourceFileId, :partNumber, :etag, :byteSize, :now)
ON CONFLICT(source_file_id, part_number) DO UPDATE SET
  etag = excluded.etag, byte_size = excluded.byte_size, updated_at = excluded.updated_at;
