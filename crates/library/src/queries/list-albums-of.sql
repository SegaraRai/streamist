-- @type id String
SELECT DISTINCT item.owner AS id FROM json_each(:tracks) AS asked
CROSS JOIN entity ON entity.copy = :copy AND entity.id = asked.value
CROSS JOIN item ON item.n = entity.n WHERE item.owner IS NOT NULL;
