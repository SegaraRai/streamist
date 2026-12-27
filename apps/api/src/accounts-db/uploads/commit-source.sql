UPDATE upload_sources
SET committed_at = :now
WHERE user_id = :userId AND id = :sourceId AND committed_at IS NULL;
