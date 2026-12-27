UPDATE artifacts
SET status = 'planned', object_key = NULL
WHERE item_id = :itemId;
