SELECT end_revision, entity_count
FROM migration_batches
WHERE batch_id = :batchId;
