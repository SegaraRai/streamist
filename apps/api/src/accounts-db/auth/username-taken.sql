-- The limit makes the result a row or null: without it, Reylo returns a list, which is always truthy.
SELECT 1 AS found
FROM users
WHERE username = :username COLLATE NOCASE
LIMIT 1;
