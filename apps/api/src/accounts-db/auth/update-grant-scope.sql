UPDATE oauth_grants
SET scope = :scope
WHERE id = :grantId AND user_id = :userId
RETURNING id;
