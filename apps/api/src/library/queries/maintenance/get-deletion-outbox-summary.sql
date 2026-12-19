SELECT
  COALESCE(SUM(CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END), 0) AS pending,
  COALESCE(SUM(CASE WHEN completed_at IS NULL AND lease_expires_at > :now THEN 1 ELSE 0 END), 0)
    AS leased,
  COALESCE(SUM(CASE WHEN completed_at IS NULL AND attempt > 0 THEN 1 ELSE 0 END), 0) AS retrying,
  COALESCE(SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed,
  COALESCE(
    SUM(CASE WHEN completed_at IS NOT NULL AND last_error = 'still_referenced' THEN 1 ELSE 0 END),
    0
  ) AS protected
FROM deletion_outbox;
