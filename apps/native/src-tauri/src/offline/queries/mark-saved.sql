UPDATE track SET queued = NULL,
  bytes = (SELECT bytes FROM file WHERE account = :account AND path = :path)
WHERE account = :account AND profile = :profile AND id = :id AND path = :path
  AND EXISTS (SELECT 1 FROM file WHERE account = :account AND path = :path);
