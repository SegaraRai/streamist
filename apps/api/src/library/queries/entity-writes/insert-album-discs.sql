INSERT INTO album_discs(album_id, position, disc_number, title, catalog)
SELECT :ownerId, item.key, item.value ->> 'discNumber', item.value ->> 'title', item.value ->> 'catalog'
FROM json_each(:discsJson) AS item;
