SELECT item_id FROM cloud_dispatch
WHERE item_id = :itemId AND token = :token AND expires_at > :now;
