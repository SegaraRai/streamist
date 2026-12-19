SELECT challenge, username, display_name
FROM auth_challenges
WHERE id = :id AND kind = 'registration' AND expires_at > :now;
