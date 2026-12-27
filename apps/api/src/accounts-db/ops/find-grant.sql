SELECT id, client_id
FROM oauth_grants
WHERE id = :grantId AND user_id = :userId;
