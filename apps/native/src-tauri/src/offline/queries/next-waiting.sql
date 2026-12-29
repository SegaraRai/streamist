SELECT account, profile, id, path FROM track
WHERE queued IS NOT NULL AND account NOT IN (SELECT value FROM json_each(:skipped))
ORDER BY queued LIMIT 1;
