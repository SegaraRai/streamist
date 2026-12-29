SELECT DISTINCT item.id FROM json_each(:tracks) AS asked
CROSS JOIN entry ON entry.track = asked.value
CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = :copy;
