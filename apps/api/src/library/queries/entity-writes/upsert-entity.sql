INSERT INTO entities(entity_type, entity_id, payload, revision, deleted, updated_at)
VALUES (:entityType, :entityId, :payload, :revision, 0, :updatedAt)
ON CONFLICT(entity_type, entity_id) DO UPDATE SET
  payload = excluded.payload,
  revision = excluded.revision,
  deleted = 0,
  updated_at = excluded.updated_at;
