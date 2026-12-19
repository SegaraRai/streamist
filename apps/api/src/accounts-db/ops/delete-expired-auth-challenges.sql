DELETE FROM auth_challenges
WHERE expires_at <= :now;
