SELECT challenge
FROM auth_challenges
WHERE id = :id AND invitation_id IS NOT NULL AND expires_at > :now;
