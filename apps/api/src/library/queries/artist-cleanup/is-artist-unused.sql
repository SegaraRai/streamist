SELECT 1 AS unused
FROM entities AS artist
WHERE artist.entity_type = 'artist'
  AND artist.entity_id = :artistId
  AND artist.deleted = 0
  AND coalesce(json_extract(artist.payload, '$.description'), '') = ''
  AND json_extract(artist.payload, '$.sortName') IS NULL
  AND coalesce(json_array_length(artist.payload, '$.aliases'), 0) = 0
  AND NOT EXISTS (
    SELECT 1
    FROM entities AS owner, json_each(owner.payload, '$.credits') AS credit
    WHERE owner.entity_type IN ('album', 'track')
      AND owner.deleted = 0
      AND json_extract(credit.value, '$.artistId') = artist.entity_id
      AND owner.entity_id NOT IN (SELECT value FROM json_each(:deleted))
  )
  AND NOT EXISTS (
    SELECT 1
    FROM images
    JOIN entities AS image
      ON image.entity_type = 'image' AND image.entity_id = images.image_id
    WHERE images.owner_type = 'artist'
      AND images.owner_id = artist.entity_id
      AND image.deleted = 0
  );
