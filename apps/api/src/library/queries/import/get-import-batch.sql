SELECT end_revision, entity_count
FROM import_batches
WHERE batch_id = :batchId;
