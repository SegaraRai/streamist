SELECT COALESCE(SUM(bytes), 0) AS bytes FROM track WHERE queued IS NOT NULL;
