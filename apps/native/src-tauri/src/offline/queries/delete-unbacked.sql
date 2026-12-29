DELETE FROM track WHERE queued IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM file WHERE file.account = track.account AND file.path = track.path);
