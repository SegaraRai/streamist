SELECT object_key, upload_id
FROM uploads
WHERE source_file_id = :sourceFileId AND user_id = :userId AND completed_at IS NULL;
