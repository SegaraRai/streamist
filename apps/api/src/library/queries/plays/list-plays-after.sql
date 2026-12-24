SELECT *
FROM plays
WHERE seq > :after AND profile_id = :profileId
ORDER BY seq
LIMIT :limit;
