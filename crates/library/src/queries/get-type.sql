SELECT item.type FROM entity CROSS JOIN item ON item.n = entity.n
WHERE entity.copy = :copy AND entity.id = :id;
