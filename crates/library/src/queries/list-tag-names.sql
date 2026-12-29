-- @type name String
SELECT entity.id, json_extract(entity.value, '$.name') AS name FROM item
CROSS JOIN entity USING (n) WHERE item.copy = :copy AND item.type = 'tag';
