DELETE FROM import_batches
WHERE applied_at < :cutoff;
