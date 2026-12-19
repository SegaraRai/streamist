SELECT part_number, etag, byte_size
FROM upload_parts
WHERE source_file_id = :sourceFileId
ORDER BY part_number;
