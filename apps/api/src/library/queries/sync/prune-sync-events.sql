DELETE FROM sync_events
WHERE revision <= :oldest;
