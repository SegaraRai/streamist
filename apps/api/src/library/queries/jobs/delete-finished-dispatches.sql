DELETE FROM cloud_dispatch
WHERE item_id IN (
  SELECT d.item_id FROM cloud_dispatch AS d
  JOIN job_items AS i USING (item_id)
  WHERE i.status NOT IN ('pending', 'running')
);
