SELECT MAX(purge_id) AS purge_id
FROM play_purges
WHERE profile_id = :profileId;
