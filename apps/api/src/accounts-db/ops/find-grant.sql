SELECT family_id
FROM oauth_grants
WHERE family_id = :familyId AND user_id = :userId;
