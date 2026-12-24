-- The unary plus has SQLite start from `after` instead of reading all plays of the profile.
SELECT *
FROM plays
WHERE seq > :after AND +profile_id = :profileId
ORDER BY seq
LIMIT :limit;
