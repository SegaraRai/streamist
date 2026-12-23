SELECT artist.entity_id AS id
FROM entities AS artist
WHERE artist.entity_type = 'artist'
  AND artist.entity_id IN (SELECT value FROM json_each(:artistIds))
  AND artist.deleted = 0
  AND coalesce(json_extract(artist.payload, '$.description'), '') = ''
  AND json_extract(artist.payload, '$.sortName') IS NULL
  AND coalesce(json_array_length(artist.payload, '$.aliases'), 0) = 0
  -- Neither list depends on the artist, so each is made once however many artists are asked about.
  AND artist.entity_id NOT IN (
    SELECT json_extract(credit.value, '$.artistId')
    FROM entities AS owner, json_each(owner.payload, '$.credits') AS credit
    WHERE owner.entity_type IN ('album', 'track')
      AND owner.deleted = 0
      AND json_extract(credit.value, '$.artistId') IS NOT NULL
      AND owner.entity_id NOT IN (SELECT value FROM json_each(:ignoredOwnerIds))
  )
  AND artist.entity_id NOT IN (
    SELECT images.owner_id
    FROM images
    JOIN entities AS image
      ON image.entity_type = 'image' AND image.entity_id = images.image_id
    WHERE images.owner_type = 'artist'
      AND images.owner_id IS NOT NULL
      AND image.deleted = 0
  );
