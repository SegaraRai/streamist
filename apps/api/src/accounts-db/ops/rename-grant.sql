UPDATE oauth_grants
SET name = :name
WHERE id = :grantId AND user_id = :userId
RETURNING id;
