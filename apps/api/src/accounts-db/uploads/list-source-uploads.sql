SELECT source_id, source_file_id, object_key, filename, kind, media_type, byte_size,
       expected_sha256, image_owner, cue_binding, text_encoding, status, created_at
FROM uploads
WHERE user_id = :userId AND source_id = :sourceId AND status <> 'aborted'
ORDER BY created_at, source_file_id;
