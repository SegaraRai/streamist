DELETE FROM auth_challenges
WHERE id = :id AND user_id = :userId;
