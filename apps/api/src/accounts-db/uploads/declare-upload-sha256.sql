UPDATE uploads
SET expected_sha256 = :expectedSha256
WHERE source_file_id = :sourceFileId AND user_id = :userId AND expected_sha256 IS NULL;
