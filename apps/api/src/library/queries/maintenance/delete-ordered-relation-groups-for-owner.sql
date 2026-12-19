DELETE FROM ordered_relation_groups
WHERE owner_type = :ownerType AND owner_id = :ownerId;
