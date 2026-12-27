SELECT user_id, source_id, source_file_id, upload_id, filename, kind, media_type, byte_size,
       created_at, last_activity_at, object_key, cue_binding
FROM uploads
WHERE user_id = :userId AND completed_at IS NULL
ORDER BY last_activity_at DESC
LIMIT 100;
