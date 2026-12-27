SELECT challenge
FROM auth_challenges
WHERE id = :id AND user_id = :userId AND expires_at > :now;
