SELECT item_id, position
FROM ordered_relations
WHERE owner_type = :ownerType AND owner_id = :ownerId AND field = :field
ORDER BY position;
