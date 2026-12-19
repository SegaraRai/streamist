INSERT INTO mutation_receipts (mutation_id, receipt, created_at)
VALUES (:mutationId, :receipt, :createdAt)
ON CONFLICT (mutation_id) DO NOTHING;
