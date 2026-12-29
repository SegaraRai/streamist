SELECT item.id FROM credit CROSS JOIN item ON item.n = credit.owner
WHERE credit.copy = :copy AND credit.artist = :artist AND item.type = 'album';
