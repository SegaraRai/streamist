DELETE FROM auth_challenges
WHERE id = :id AND kind = 'authentication'
RETURNING id;
