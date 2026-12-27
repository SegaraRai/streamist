DELETE FROM auth_challenges
WHERE id = :id AND invitation_id IS NULL AND user_id IS NULL
RETURNING id;
