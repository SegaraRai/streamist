SELECT state, target_release_id, ready_release_id, message, started_at, ready_at, updated_at
FROM deployment_readiness
WHERE capability = :capability;
