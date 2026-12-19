DELETE FROM oauth_client_metadata
WHERE expires_at <= :cutoff
  AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_client_metadata.client_id);
