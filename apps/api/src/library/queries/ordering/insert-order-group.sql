INSERT INTO ordered_relation_groups (owner_type, owner_id, field)
VALUES (:ownerType, :ownerId, :field)
ON CONFLICT (owner_type, owner_id, field) DO NOTHING;
