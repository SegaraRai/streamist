-- @type title String
-- @type aliases String
SELECT item.id,
  COALESCE(json_extract(entity.value, '$.title'), json_extract(entity.value, '$.name'), '') AS title,
  COALESCE(json_extract(entity.value, '$.aliases'), '[]') AS aliases
FROM item CROSS JOIN entity USING (n)
WHERE item.copy = :copy AND item.type = :type ORDER BY item.id;
