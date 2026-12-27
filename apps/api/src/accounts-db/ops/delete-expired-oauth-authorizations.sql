DELETE FROM oauth_authorizations
WHERE expires_at <= :now;
