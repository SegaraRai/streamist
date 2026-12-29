SELECT item.id FROM entry CROSS JOIN entity ON entity.copy = :copy AND entity.id = entry.track
CROSS JOIN item ON item.n = entity.n
WHERE entry.playlist = (SELECT n FROM entity WHERE copy = :copy AND id = :playlist)
ORDER BY entry.position LIMIT :limit OFFSET :offset;
