SELECT id
FROM artists
WHERE unixepoch(created_at) < :madeBefore;
