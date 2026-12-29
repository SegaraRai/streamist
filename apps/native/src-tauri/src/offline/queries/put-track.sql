INSERT INTO track (account, profile, id, path, bytes, queued)
VALUES (:account, :profile, :id, :path, :bytes, :queued)
ON CONFLICT DO UPDATE SET path = excluded.path, bytes = excluded.bytes, queued = excluded.queued;
