SELECT client_id, client_name, redirect_uris, expires_at
FROM oauth_client_metadata
WHERE client_id = :clientId;
