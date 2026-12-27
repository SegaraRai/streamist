UPDATE artifacts
SET status = :status, object_key = :objectKey
WHERE artifact_id = :artifactId AND item_id = :itemId;
