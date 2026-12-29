-- @type albums u32
SELECT COUNT(*) AS albums FROM credit CROSS JOIN item ON item.n = credit.owner
WHERE credit.copy = :copy AND credit.artist = :artist AND credit.performs
  AND item.type = 'album';
