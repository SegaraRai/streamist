-- Omits playlist entries for all playlists except the currently viewed one.
SELECT IIF(item.type = 'playlist' AND item.id IS NOT :shown,
  json_set(entity.value, '$.entries', json('[]')), entity.value) AS value
FROM entity CROSS JOIN item USING (n) WHERE entity.copy = :copy AND entity.id = :id;
