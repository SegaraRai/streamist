UPDATE job_items
SET status = :status, error_json = NULL,
    skipped_pictures = COALESCE(:skippedPictures::nullable(integer), skipped_pictures),
    lease_owner = NULL, lease_expires_at = NULL, updated_at = :now
WHERE job_id = :jobId AND item_id = :itemId
  AND status = 'running' AND lease_owner = :owner AND attempt = :fence;
