UPDATE job_items
SET cloud_priority = (SELECT json_extract(payload, '$.kind') = 'repair' FROM jobs WHERE job_id = :jobId)
WHERE job_id = :jobId;
