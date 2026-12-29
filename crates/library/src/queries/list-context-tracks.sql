SELECT id FROM item WHERE copy = :copy AND type = 'track' AND owner IS NOT NULL
  AND unixepoch(created, 'subsec') <= unixepoch(:startedAt, 'subsec')
ORDER BY owner, disc, number, id;
