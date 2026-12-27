UPDATE job_items
SET error_json = NULL, pending_cue_json = NULL, updated_at = :now
WHERE job_id = :jobId AND item_id = :itemId
RETURNING item_id;
