SELECT object_key, byte_size
FROM uploads
WHERE source_file_id = :sourceFileId AND user_id = :userId AND upload_id = :uploadId AND completed_at IS NULL;
