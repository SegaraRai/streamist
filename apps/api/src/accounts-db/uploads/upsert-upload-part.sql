INSERT INTO upload_parts (source_file_id, part_number, etag, byte_size)
VALUES (:sourceFileId, :partNumber, :etag, :byteSize)
ON CONFLICT(source_file_id, part_number) DO UPDATE SET
  etag = excluded.etag, byte_size = excluded.byte_size;
