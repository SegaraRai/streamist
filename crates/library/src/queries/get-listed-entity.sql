-- With the entries of no playlist but the one that a page is of.
SELECT IIF(item.type = 'playlist' AND item.id IS NOT :shown,
  json_set(entity.value, '$.entries', json('[]')), entity.value) AS value
FROM entity CROSS JOIN item USING (n) WHERE entity.copy = :copy AND entity.id = :id;
