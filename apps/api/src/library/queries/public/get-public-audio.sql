SELECT object_key, media_type, NULL AS filename
FROM audio_variants
WHERE id = :id;
