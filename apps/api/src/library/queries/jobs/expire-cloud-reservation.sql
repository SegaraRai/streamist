DELETE FROM cloud_dispatch
WHERE item_id = :itemId AND token = :token
  AND EXISTS (
    SELECT 1 FROM job_items
    WHERE item_id = cloud_dispatch.item_id AND status = 'pending' AND lease_owner IS NULL
  );
