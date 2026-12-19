INSERT INTO oauth_client_metadata
  (client_id, client_name, redirect_uris, fetched_at, expires_at)
VALUES (:clientId, :clientName, :redirectUris, :fetchedAt, :expiresAt)
ON CONFLICT(client_id) DO UPDATE SET
  client_name = excluded.client_name,
  redirect_uris = excluded.redirect_uris,
  fetched_at = excluded.fetched_at,
  expires_at = excluded.expires_at;
