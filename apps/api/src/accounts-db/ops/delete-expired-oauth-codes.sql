DELETE FROM oauth_authorization_codes
WHERE expires_at <= :now;
