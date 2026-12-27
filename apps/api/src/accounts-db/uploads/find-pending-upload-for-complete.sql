SELECT object_key, upload_id, filename, kind, media_type, byte_size, expected_sha256,
       cue_binding, attachment
FROM uploads
WHERE source_file_id = :sourceFileId AND source_id = :sourceId AND user_id = :userId AND completed_at IS NULL;
