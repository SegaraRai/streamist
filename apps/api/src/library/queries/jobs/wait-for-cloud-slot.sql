UPDATE cloud_dispatch
SET waiting_since = COALESCE(waiting_since, :now)
WHERE item_id = :itemId;
