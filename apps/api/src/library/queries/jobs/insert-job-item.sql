INSERT INTO job_items(item_id, job_id, payload, status, updated_at)
VALUES (:itemId, :jobId, :payload, 'pending', :updatedAt);
