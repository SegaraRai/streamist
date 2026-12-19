INSERT INTO migration_batches (
  batch_id,
  start_revision,
  end_revision,
  entity_count,
  applied_at
)
VALUES (
  :batchId,
  :startRevision,
  :endRevision,
  :entityCount,
  :appliedAt
);
