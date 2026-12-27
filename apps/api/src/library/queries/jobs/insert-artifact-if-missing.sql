INSERT INTO artifacts (artifact_id, item_id, status)
VALUES (:artifactId, :itemId, 'planned')
ON CONFLICT (artifact_id) DO NOTHING;
