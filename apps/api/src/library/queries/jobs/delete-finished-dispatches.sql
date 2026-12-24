-- Starts from the few dispatches: a join would have SQLite read every item of every job.
DELETE FROM cloud_dispatch
WHERE NOT EXISTS (
  SELECT 1 FROM job_items AS item
  WHERE item.item_id = cloud_dispatch.item_id AND item.status IN ('pending', 'running')
);
