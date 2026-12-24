SELECT purge_id
FROM play_purges
WHERE profile_id = :profileId AND started_from <= :startedAt AND started_until > :startedAt
LIMIT 1;
