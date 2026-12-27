SELECT COALESCE(SUM(byte_size), 0) AS bytes
FROM source_files
WHERE object_key IS NOT NULL;
