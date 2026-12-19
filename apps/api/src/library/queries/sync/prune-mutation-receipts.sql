DELETE FROM mutation_receipts
WHERE created_at < :cutoff;
