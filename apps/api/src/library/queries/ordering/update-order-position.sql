UPDATE ordered_relations
SET position = :position
WHERE owner_type = :ownerType AND owner_id = :ownerId AND field = :field AND item_id = :itemId;
