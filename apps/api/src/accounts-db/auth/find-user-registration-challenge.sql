SELECT challenge
FROM auth_challenges
WHERE id = :id AND kind = 'registration' AND user_id = :userId AND expires_at > :now;
