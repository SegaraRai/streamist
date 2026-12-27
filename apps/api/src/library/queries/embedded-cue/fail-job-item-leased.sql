UPDATE job_items
SET status = 'failed', error_json = :errorJson, pending_cue_json = :pendingCueJson,
    lease_owner = NULL, lease_expires_at = NULL, updated_at = :now
WHERE job_id = :jobId AND item_id = :itemId
  AND status = 'running' AND lease_owner = :leaseOwner AND attempt = :attempt;
