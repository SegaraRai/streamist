INSERT INTO ingest_expectations (item_id, entities)
VALUES (:itemId, :entities)
ON CONFLICT (item_id) DO UPDATE SET entities = excluded.entities;
