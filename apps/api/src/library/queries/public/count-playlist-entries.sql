SELECT playlist_id AS id, COUNT(*) AS entries
FROM playlist_entries
WHERE playlist_id IN (SELECT value FROM json_each(:idsJson))
GROUP BY playlist_id;
