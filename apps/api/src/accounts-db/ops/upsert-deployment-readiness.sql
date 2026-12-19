INSERT INTO deployment_readiness
  (capability, state, target_release_id, ready_release_id, message, started_at, ready_at, updated_at)
VALUES ('mediaTransform', :state, :targetReleaseId, :readyReleaseId, :message, :startedAt, :readyAt, :updatedAt)
ON CONFLICT(capability) DO UPDATE SET
  state = excluded.state,
  target_release_id = excluded.target_release_id,
  ready_release_id = excluded.ready_release_id,
  message = excluded.message,
  started_at = CASE
    WHEN deployment_readiness.target_release_id = excluded.target_release_id
    THEN deployment_readiness.started_at ELSE excluded.started_at END,
  ready_at = excluded.ready_at,
  updated_at = excluded.updated_at;
