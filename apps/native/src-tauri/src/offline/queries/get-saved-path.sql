SELECT path FROM track
WHERE account = :account AND profile = :profile AND id = :id AND queued IS NULL;
