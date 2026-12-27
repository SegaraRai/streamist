DELETE FROM oauth_authorizations
WHERE request_hash = :requestHash AND user_id = :userId AND code_hash IS NULL;
