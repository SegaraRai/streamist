INSERT INTO artist_aliases(artist_id, position, name)
SELECT :ownerId, item.key, item.value
FROM json_each(:aliasesJson) AS item;
