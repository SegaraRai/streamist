INSERT INTO oauth_authorization_requests
  (token_hash, user_id, client_id, redirect_uri, code_challenge, scope, state, expires_at, created_at,
   device_name)
VALUES (:tokenHash, :userId, :clientId, :redirectUri, :codeChallenge, :scope, :state, :expiresAt, :createdAt,
        :deviceName);
