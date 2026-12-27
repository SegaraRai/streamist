SELECT variant.id AS variant_id, variant.image_id, variant.purpose, variant.width, variant.height
FROM image_variants AS variant
JOIN records AS record ON record.id = variant.id
WHERE variant.image_id IN (
  SELECT id FROM images
  WHERE COALESCE(album_id, artist_id, playlist_id) IN (SELECT value FROM json_each(:idsJson))
)
ORDER BY variant.image_id, variant.width, record.revision, variant.id;
