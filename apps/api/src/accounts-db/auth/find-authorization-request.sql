SELECT client_id, redirect_uri, scope, state, device_name
FROM oauth_authorizations
WHERE request_hash = :requestHash AND user_id = :userId AND expires_at > :now
  AND code_hash IS NULL;
