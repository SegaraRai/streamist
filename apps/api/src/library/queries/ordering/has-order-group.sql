SELECT 1 AS present
FROM ordered_relation_groups
WHERE owner_type = :ownerType AND owner_id = :ownerId AND field = :field
LIMIT 1;
