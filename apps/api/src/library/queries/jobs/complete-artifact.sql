UPDATE artifacts
SET status = :status,
    object_key = :objectKey,
    checksum = :checksum,
    payload = json_set(
      payload, '$.status', :status, '$.objectKey', json(:objectKeyJson),
      '$.updatedAt', :updatedAtIso
    ),
    updated_at = :updatedAt
WHERE artifact_id = :artifactId AND item_id = :itemId;
