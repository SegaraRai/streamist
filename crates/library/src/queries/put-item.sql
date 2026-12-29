INSERT INTO item (n, copy, type, id, owner, disc, number, created, updated, sort_key)
VALUES (:n, :copy, :type, :id, :owner, :disc, :number, :created, :updated, :sort_key)
ON CONFLICT (n) DO UPDATE SET owner = excluded.owner, disc = excluded.disc,
  number = excluded.number, created = excluded.created,
  updated = excluded.updated, sort_key = excluded.sort_key;
