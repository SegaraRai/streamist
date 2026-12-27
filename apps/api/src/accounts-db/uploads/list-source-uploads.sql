SELECT source_file_id, object_key, filename, kind, byte_size,
       expected_sha256, image_owner, cue_binding, text_encoding, completed_at
FROM uploads
WHERE user_id = :userId AND source_id = :sourceId
ORDER BY created_at, source_file_id;
