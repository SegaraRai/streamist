DELETE FROM uploads
WHERE source_file_id = :sourceFileId AND user_id = :userId;
