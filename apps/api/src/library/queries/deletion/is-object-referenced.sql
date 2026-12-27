SELECT 1 AS present FROM source_files WHERE object_key = :objectKey
UNION ALL
SELECT 1 AS present FROM audio_variants WHERE object_key = :objectKey
UNION ALL
SELECT 1 AS present FROM image_variants WHERE object_key = :objectKey
LIMIT 1;
