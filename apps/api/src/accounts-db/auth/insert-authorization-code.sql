INSERT INTO oauth_authorization_codes
  (token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
   expires_at, created_at, name)
VALUES (:tokenHash, :requestHash, :userId, :clientId, :redirectUri, :codeChallenge, :scope,
        :expiresAt, :createdAt, :name);
