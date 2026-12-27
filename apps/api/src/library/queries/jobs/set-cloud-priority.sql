UPDATE job_items
SET cloud_priority = (SELECT kind = 'repair' FROM jobs WHERE job_id = :jobId)
WHERE job_id = :jobId;
