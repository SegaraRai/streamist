INSERT INTO deployment_releases (component, release_id, deployment_id, deployed_at)
VALUES (:component, :releaseId, :deploymentId, :deployedAt)
ON CONFLICT(component) DO UPDATE SET
  release_id = excluded.release_id,
  deployment_id = excluded.deployment_id,
  deployed_at = excluded.deployed_at;
