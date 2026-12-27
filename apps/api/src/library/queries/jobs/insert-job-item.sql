INSERT INTO job_items
  (item_id, job_id, source_file_id, filename, status, cloud_priority, updated_at)
VALUES (:itemId, :jobId, :sourceFileId, :filename, 'pending', :cloudPriority, :now);
