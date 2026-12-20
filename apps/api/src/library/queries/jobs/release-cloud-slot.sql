UPDATE cloud_dispatch
SET slot = NULL, waiting_since = NULL
WHERE item_id = :itemId AND EXISTS (
  SELECT 1 FROM job_items WHERE item_id = :itemId AND lease_owner = :owner AND attempt = :fence
);
