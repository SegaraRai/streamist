-- @type title String
-- @type artist String
-- @type released String
SELECT item.id, item.created,
  COALESCE(json_extract(entity.value, '$.sortTitle'), json_extract(entity.value, '$.title'), '') AS title,
  COALESCE(json_extract(artist.value, '$.sortName'), json_extract(artist.value, '$.name'), '') AS artist,
  COALESCE(SUBSTR(
    json_extract(entity.value, '$.releaseDate.value'), 1,
    CASE json_extract(entity.value, '$.releaseDate.precision') WHEN 'year' THEN 4 WHEN 'month' THEN 7 ELSE 10 END
  ), '') AS released
FROM item CROSS JOIN entity USING (n)
LEFT JOIN entity AS artist ON artist.copy = item.copy AND artist.id = (
  SELECT json_extract(credit.value, '$.artistId')
  FROM json_each(entity.value, '$.credits') AS credit
  WHERE COALESCE(json_extract(credit.value, '$.role'), 'primary') = 'primary'
  ORDER BY credit.key LIMIT 1
)
WHERE item.copy = :copy AND item.type = 'album';
