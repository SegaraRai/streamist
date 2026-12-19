UPDATE oauth_grants
SET name = :name
WHERE family_id = :familyId AND user_id = :userId
RETURNING family_id;
