INSERT INTO oauth_authorizations
  (request_hash, user_id, client_id, redirect_uri, code_challenge, scope, state, device_name,
   expires_at)
VALUES (:requestHash, :userId, :clientId, :redirectUri, :codeChallenge, :scope, :state, :deviceName,
        :expiresAt);
