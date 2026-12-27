SELECT challenge
FROM auth_challenges
WHERE id = :id AND invitation_id IS NULL AND user_id IS NULL AND expires_at > :now;
