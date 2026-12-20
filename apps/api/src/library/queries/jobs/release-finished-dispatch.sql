DELETE FROM cloud_dispatch
WHERE item_id = :itemId AND EXISTS (
  SELECT 1 FROM job_items WHERE item_id = :itemId AND status != 'running'
)
RETURNING item_id;
