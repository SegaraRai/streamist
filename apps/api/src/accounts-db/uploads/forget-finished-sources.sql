-- Those that no upload is left of, and those committed long enough ago that no answer to the commit
-- can still be waited for. One with an upload on its way stays until that is completed or given up.
DELETE FROM upload_sources
WHERE NOT EXISTS (
    SELECT 1 FROM uploads
    WHERE uploads.user_id = upload_sources.user_id AND uploads.source_id = upload_sources.id
  )
  OR (committed_at < :committedBefore AND NOT EXISTS (
    SELECT 1 FROM uploads
    WHERE uploads.user_id = upload_sources.user_id AND uploads.source_id = upload_sources.id
      AND uploads.completed_at IS NULL
  ));
