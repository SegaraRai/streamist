SELECT
  (SELECT COUNT(*) FROM job_items) AS jobItems,
  (SELECT COUNT(*) FROM artifacts) AS artifacts,
  (SELECT COALESCE(SUM(length(CAST(command AS BLOB))), 0) FROM job_commands) AS commandBytes,
  (SELECT COUNT(*) FROM sync_events) AS syncEvents,
  (SELECT COUNT(*) FROM plays) AS plays;
