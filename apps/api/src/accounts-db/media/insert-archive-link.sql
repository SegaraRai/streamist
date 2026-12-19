INSERT INTO media_archive_links
  (token_hash, user_id, profile_id, request, created_at, expires_at)
VALUES (:tokenHash, :userId, :profileId, :request, :createdAt, :expiresAt);
