SELECT DISTINCT entity.id FROM json_each(:ids) AS asked
CROSS JOIN entity ON entity.copy = :copy AND entity.id = asked.value
CROSS JOIN item ON item.n = entity.n WHERE item.type = :type;
