DELETE FROM oauth_authorization_requests
WHERE expires_at <= :now;
