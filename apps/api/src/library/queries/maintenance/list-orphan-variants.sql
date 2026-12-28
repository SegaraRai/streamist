SELECT id, 'audioVariant' AS entity_type, object_key
FROM audio_variants
WHERE NOT EXISTS (SELECT 1 FROM tracks WHERE tracks.id = audio_variants.track_id)
UNION ALL
SELECT id, 'imageVariant' AS entity_type, object_key
FROM image_variants
WHERE NOT EXISTS (SELECT 1 FROM images WHERE images.id = image_variants.image_id);
