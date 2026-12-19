INSERT INTO artifacts(artifact_id, item_id, payload, status, updated_at)
VALUES (:artifactId, :itemId, :payload, 'planned', :updatedAt)
ON CONFLICT(artifact_id) DO NOTHING;
