SELECT id, path, bytes, queued FROM track WHERE account = :account AND profile = :profile
ORDER BY queued, id;
