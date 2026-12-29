SELECT id FROM item WHERE copy = :copy AND type = 'track' AND owner IS NOT NULL
ORDER BY owner, disc, number, id LIMIT :limit OFFSET :offset;
