SELECT revision, operation
FROM sync_events
WHERE revision > :after
ORDER BY revision
LIMIT :limit;
