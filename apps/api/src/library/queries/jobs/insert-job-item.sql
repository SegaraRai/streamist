INSERT INTO job_items(item_id, job_id, payload, status, updated_at, cloud_priority)
VALUES (:itemId, :jobId, :payload, 'pending', :updatedAt, :cloudPriority);
