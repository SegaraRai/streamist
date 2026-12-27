UPDATE job_items
SET pending_cue_json = NULL
WHERE job_id = :jobId AND item_id = :itemId;
