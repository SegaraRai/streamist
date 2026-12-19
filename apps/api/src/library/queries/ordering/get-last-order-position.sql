SELECT position
FROM ordered_relations
WHERE owner_type = :ownerType
  AND owner_id = :ownerId
  AND field = :field
  AND item_id <> :movedItemId
ORDER BY position DESC
LIMIT 1;
