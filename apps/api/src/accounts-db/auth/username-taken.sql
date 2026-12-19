SELECT 1 AS found
FROM users
WHERE username = :username COLLATE NOCASE;
