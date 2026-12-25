SELECT family_id, client_id
FROM oauth_grants
WHERE family_id = :familyId AND user_id = :userId;
